/**
 * Store contract tests. Every Store implementation runs this suite against a
 * real database (D1 via Miniflare today; Postgres later). It also exercises the
 * analysis and sync code end-to-end on top of the store.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { brandRegexFor, loadConfig, type SearchkeepConfig } from '../config.js';
import { addDays } from '../dates.js';
import type { SitemapContents, SourceClients } from '../sources.js';
import type { Store } from '../store.js';
import {
  GSC_BRANDED_SINCE,
  GSC_GENERATIVE_AI_SINCE,
  type GscSearchType,
  type PerformanceDimension,
  type SearchFactInput,
  type UrlInspectionInput,
} from '../types.js';
import { SourceError } from '../http.js';
import { runSync, type SyncContext } from '../sync/run-sync.js';
import { syncProgress } from '../sync/progress.js';
import { classifyBrandQueries } from '../brand.js';
import { syncKeys, type BackoffMap } from '../sync/state.js';
import {
  comparePeriods,
  findCannibalization,
  findContentDecay,
  findCtrAnomalies,
  findQuickWins,
  queryPerformance,
} from '../analysis/search.js';
import { aiCrawlers, geoFunnel, searchCrawlers } from '../analysis/geo.js';
import { indexCoverage, listSites, setupStatus } from '../analysis/ops.js';
import { evaluateReadiness } from '../auth/readiness.js';
import { appContract } from './app-contract.js';
import { rangeContract } from './range-contract.js';

export { appContract, rangeContract };

const SITE = {
  id: 'acme',
  domain: 'acme.com',
  gscProperty: 'sc-domain:acme.com',
  bingSiteUrl: 'https://acme.com/',
  cloudflareZoneId: 'zone1',
  webAnalyticsSiteTag: 'tag1',
};

const SITE_2 = {
  id: 'beta',
  domain: 'beta.dev',
  gscProperty: 'sc-domain:beta.dev',
  bingSiteUrl: 'https://beta.dev/',
  cloudflareZoneId: 'zone2',
  webAnalyticsSiteTag: 'tag2',
};

/** Without Cloudflare: for tests about the search sources (the Cloudflare lookback is many units). */
const searchOnly = (site: typeof SITE) => ({ ...site, cloudflareZoneId: undefined, webAnalyticsSiteTag: undefined });

/**
 * Search types and search appearance are off unless a test turns them on, so the tests about
 * budgets and call counts keep counting web search only.
 */
function config(extra: Record<string, string> = {}, sites: object[] = [SITE]): SearchkeepConfig {
  return loadConfig({
    SITES: JSON.stringify(sites),
    BRAND_REGEX: 'acme',
    CLOUDFLARE_ACCOUNT_ID: 'acct',
    GSC_SEARCH_TYPES: 'none',
    GSC_SEARCH_APPEARANCE: 'false',
    GSC_BRANDED: 'false',
    GSC_GENERATIVE_AI: 'false',
    ...extra,
  });
}

/** Every contract test. The parts are exported too, so an implementation can run them in parallel files. */
export function storeContract(name: string, makeStore: () => Promise<Store>): void {
  siteContract(name, makeStore);
  appContract(name, makeStore);
  rangeContract(name, makeStore);
}

export function siteContract(name: string, makeStore: () => Promise<Store>): void {
  describe(`Store contract: ${name}`, () => {
    let store: Store;
    beforeEach(async () => {
      store = await makeStore();
      await store.syncSites([SITE]);
    });

    it('stores metadata', async () => {
      expect(await store.getMeta('k')).toBeNull();
      await store.setMeta('k', 'v1');
      await store.setMeta('k', 'v2');
      expect(await store.getMeta('k')).toBe('v2');
      await store.deleteMeta('k');
      expect(await store.getMeta('k')).toBeNull();
      await store.setMeta('cf:rum:acme', '2026-10-19');
      await store.setMeta('cf:rum:from:acme', '2026-09-01');
      await store.setMeta('cf;other', 'x');
      await store.setMeta('CF:upper', 'x');
      await store.setMeta('gsc:backfill:acme', '2026-01-01');
      expect(await store.listMeta('cf:')).toEqual({ 'cf:rum:acme': '2026-10-19', 'cf:rum:from:acme': '2026-09-01' });
      expect(await store.listMeta('cf:rum:from:')).toEqual({ 'cf:rum:from:acme': '2026-09-01' });
      expect(await store.listMeta('nothing:')).toEqual({});
    });

    it('upserts facts idempotently and skips unchanged rows', async () => {
      const rows: SearchFactInput[] = [
        { date: '2026-10-01', kind: 'total', clicks: 10, impressions: 100, position: 5 },
        {
          date: '2026-10-01',
          kind: 'query_page',
          query: 'acme shoes',
          page: 'https://acme.com/shoes',
          clicks: 6,
          impressions: 50,
          position: 3,
        },
        {
          date: '2026-10-01',
          kind: 'query_page',
          query: 'red shoes',
          page: 'https://acme.com/shoes',
          clicks: 4,
          impressions: 50,
          position: 7,
        },
      ];
      expect(await store.writeSearchFacts('acme', 'gsc', rows)).toBeGreaterThan(0);
      expect(await store.writeSearchFacts('acme', 'gsc', rows)).toBe(0);
      const changed = rows.map((r, i) => (i === 2 ? { ...r, clicks: 5 } : r));
      expect(await store.writeSearchFacts('acme', 'gsc', changed)).toBe(1);
    });

    it('aggregates duplicate rows that normalize to the same key', async () => {
      await store.writeSearchFacts('acme', 'gsc', [
        { date: '2026-10-01', kind: 'query_page', query: 'q', page: '/a', clicks: 1, impressions: 10, position: 2 },
        { date: '2026-10-01', kind: 'query_page', query: 'q', page: '/a', clicks: 2, impressions: 30, position: 4 },
      ]);
      const rows = await store.queryPerformance({
        siteId: 'acme',
        source: 'gsc',
        range: { start: '2026-10-01', end: '2026-10-01' },
        dimensions: ['page'],
      });
      expect(rows).toEqual([{ page: '/a', clicks: 3, impressions: 40, ctr: 0.075, position: 3.5 }]);
    });

    describe('queryPerformance', () => {
      beforeEach(async () => {
        const facts: SearchFactInput[] = [];
        for (let i = 0; i < 14; i++) {
          const date = addDays('2026-10-01', i);
          facts.push({ date, kind: 'total', clicks: 20, impressions: 400, position: 6 });
          facts.push({ date, kind: 'query_page', query: 'acme shoes', page: '/shoes', clicks: 8, impressions: 100, position: 2 });
          facts.push({ date, kind: 'query_page', query: 'running shoes', page: '/shoes', clicks: 2, impressions: 100, position: 12 });
          facts.push({ date, kind: 'query_page', query: 'running shoes', page: '/blog/running', clicks: 3, impressions: 100, position: 9 });
        }
        await store.writeSearchFacts('acme', 'gsc', facts);
        await store.writeSearchFacts('acme', 'bing', [
          { date: '2026-10-06', kind: 'total', clicks: 5, impressions: 60 },
          { date: '2026-10-06', kind: 'query', query: 'running shoes', clicks: 3, impressions: 40, position: 4 },
          { date: '2026-10-06', kind: 'page', page: '/shoes', clicks: 4, impressions: 50, position: 3 },
        ]);
        await store.setBrandFlags(
          'acme',
          'acme',
          (await store.listQueriesForBrandClassification('acme', 'acme', 100)).map((q) => ({ id: q.id, isBrand: /acme/i.test(q.text) })),
        );
      });
      const range = { start: '2026-10-01', end: '2026-10-14' };

      it('uses site totals when no query/page dimension is requested', async () => {
        const [t] = await store.queryPerformance({ siteId: 'acme', source: 'gsc', range, dimensions: [] });
        expect(t).toMatchObject({ clicks: 280, impressions: 5600, position: 6 });
      });

      it('returns an empty list for a range without data', async () => {
        expect(
          await store.queryPerformance({
            siteId: 'acme',
            source: 'gsc',
            range: { start: '2020-01-01', end: '2020-01-02' },
            dimensions: [],
          }),
        ).toEqual([]);
      });

      it('groups by query with impression-weighted position', async () => {
        const rows = await store.queryPerformance({ siteId: 'acme', source: 'gsc', range, dimensions: ['query'], orderBy: 'clicks' });
        expect(rows.map((r) => r.query)).toEqual(['acme shoes', 'running shoes']);
        expect(rows[1]).toMatchObject({ clicks: 70, impressions: 2800, position: 10.5 });
      });

      it('groups by date and week in order', async () => {
        const days = await store.queryPerformance({
          siteId: 'acme',
          source: 'gsc',
          range,
          dimensions: ['date'],
          orderBy: 'date',
          order: 'asc',
        });
        expect(days).toHaveLength(14);
        expect(days[0]!.date).toBe('2026-10-01');
        const weeks = await store.queryPerformance({
          siteId: 'acme',
          source: 'gsc',
          range,
          dimensions: ['week'],
          orderBy: 'date',
          order: 'asc',
        });
        expect(weeks.map((w) => w.week)).toEqual(['2026-09-28', '2026-10-05', '2026-10-12']);
      });

      it('filters by brand, substring and having', async () => {
        const brand = await store.queryPerformance({
          siteId: 'acme',
          source: 'gsc',
          range,
          dimensions: ['query'],
          filters: { brand: 'brand' },
        });
        expect(brand.map((r) => r.query)).toEqual(['acme shoes']);
        const nonBrand = await store.queryPerformance({
          siteId: 'acme',
          source: 'gsc',
          range,
          dimensions: [],
          filters: { brand: 'non_brand' },
        });
        expect(nonBrand[0]).toMatchObject({ clicks: 70 });
        const blog = await store.queryPerformance({
          siteId: 'acme',
          source: 'gsc',
          range,
          dimensions: ['page'],
          filters: { pageContains: 'BLOG' },
        });
        expect(blog.map((r) => r.page)).toEqual(['/blog/running']);
        const mid = await store.queryPerformance({
          siteId: 'acme',
          source: 'gsc',
          range,
          dimensions: ['query', 'page'],
          having: { minPosition: 8, maxPosition: 20 },
        });
        expect(mid).toHaveLength(2);
      });

      it('keeps Bing query and page rows separate', async () => {
        const r = { start: '2026-10-05', end: '2026-10-11' };
        expect((await store.queryPerformance({ siteId: 'acme', source: 'bing', range: r, dimensions: ['query'] }))[0]).toMatchObject({
          query: 'running shoes',
          clicks: 3,
        });
        expect((await store.queryPerformance({ siteId: 'acme', source: 'bing', range: r, dimensions: ['page'] }))[0]).toMatchObject({
          page: '/shoes',
          clicks: 4,
        });
        expect((await store.queryPerformance({ siteId: 'acme', source: 'bing', range: r, dimensions: [] }))[0]).toMatchObject({
          clicks: 5,
        });
      });

      it("gives Bing site totals the impression-weighted position of Bing's query rows", async () => {
        // A weekly query row on a day without totals adds to the position, not to the totals.
        await store.writeSearchFacts('acme', 'bing', [
          { date: '2026-10-08', kind: 'query', query: 'shoe laces', clicks: 1, impressions: 10, position: 10 },
        ]);
        const r = { start: '2026-10-05', end: '2026-10-11' };
        expect(await store.queryPerformance({ siteId: 'acme', source: 'bing', range: r, dimensions: [] })).toEqual([
          { clicks: 5, impressions: 60, ctr: 0.0833, position: 5.2 },
        ]);
        expect(await store.queryPerformance({ siteId: 'acme', source: 'bing', range: r, dimensions: ['date'], orderBy: 'date' })).toEqual([
          { date: '2026-10-06', clicks: 5, impressions: 60, ctr: 0.0833, position: 4 },
        ]);
        const [week] = await store.queryPerformance({
          siteId: 'acme',
          source: 'bing',
          range: r,
          dimensions: ['week'],
          orderBy: 'position',
        });
        expect(week).toMatchObject({ week: '2026-10-05', clicks: 5, position: 5.2 });
        // Search Console totals keep their own position.
        expect((await store.queryPerformance({ siteId: 'acme', source: 'gsc', range, dimensions: [] }))[0]!.position).toBe(6);
      });

      it('keeps the other search types apart from web search', async () => {
        await store.writeSearchFacts(
          'acme',
          'gsc',
          [
            { date: '2026-10-02', kind: 'total', clicks: 3, impressions: 90, position: 8 },
            { date: '2026-10-02', kind: 'query_page', query: 'acme shoes', page: '/shoes', clicks: 3, impressions: 90, position: 8 },
          ],
          'image',
        );
        await store.writeSearchFacts(
          'acme',
          'gsc',
          [{ date: '2026-10-02', kind: 'page', page: '/blog/running', clicks: 7, impressions: 70 }],
          'discover',
        );
        const q = (searchType: GscSearchType, dimensions: PerformanceDimension[]) =>
          store.queryPerformance({ siteId: 'acme', source: 'gsc', searchType, range, dimensions });
        expect((await q('web', []))[0]).toMatchObject({ clicks: 280, impressions: 5600 });
        expect(await q('image', [])).toEqual([{ clicks: 3, impressions: 90, ctr: 0.0333, position: 8 }]);
        expect(await q('image', ['query'])).toEqual([{ query: 'acme shoes', clicks: 3, impressions: 90, ctr: 0.0333, position: 8 }]);
        expect(await q('discover', ['page'])).toEqual([{ page: '/blog/running', clicks: 7, impressions: 70, ctr: 0.1, position: null }]);
        expect(await q('video', [])).toEqual([]);
        // Web search data stays as it was; the latest date is web search's.
        expect((await q('web', ['page'])).map((r) => r.page)).toEqual(['/shoes', '/blog/running']);
        expect(await store.latestDate('acme', 'gsc')).toBe('2026-10-14');
      });

      it('stores search appearance on its own', async () => {
        await store.writeSearchAppearances('acme', 'web', [
          { date: '2026-10-01', appearance: 'VIDEO', clicks: 4, impressions: 40, position: 3 },
          { date: '2026-10-02', appearance: 'VIDEO', clicks: 2, impressions: 60, position: 5 },
          { date: '2026-10-02', appearance: 'REVIEW_SNIPPET', clicks: 1, impressions: 10, position: 7 },
        ]);
        expect(
          await store.writeSearchAppearances('acme', 'web', [
            { date: '2026-10-01', appearance: 'VIDEO', clicks: 4, impressions: 40, position: 3 },
          ]),
        ).toBe(0);
        const rows = await store.queryPerformance({ siteId: 'acme', source: 'gsc', range, dimensions: ['appearance'] });
        expect(rows).toEqual([
          { appearance: 'VIDEO', clicks: 6, impressions: 100, ctr: 0.06, position: 4.2 },
          { appearance: 'REVIEW_SNIPPET', clicks: 1, impressions: 10, ctr: 0.1, position: 7 },
        ]);
        const video = await store.queryPerformance({
          siteId: 'acme',
          source: 'gsc',
          range,
          dimensions: ['date'],
          filters: { appearance: 'VIDEO' },
          orderBy: 'date',
          order: 'asc',
        });
        expect(video.map((r) => [r.date, r.clicks])).toEqual([
          ['2026-10-01', 4],
          ['2026-10-02', 2],
        ]);
        await expect(
          store.queryPerformance({ siteId: 'acme', source: 'gsc', range, dimensions: ['appearance', 'query'] }),
        ).rejects.toThrow();
      });

      it("stores Google's branded split on its own", async () => {
        await store.writeSearchBranded('acme', [
          { date: '2026-10-01', branded: 'BRANDED', clicks: 4, impressions: 40, position: 1 },
          { date: '2026-10-01', branded: 'NON_BRANDED', clicks: 6, impressions: 200, position: 9 },
          { date: '2026-10-02', branded: 'BRANDED', clicks: 2, impressions: 60, position: 2 },
        ]);
        expect(
          await store.writeSearchBranded('acme', [{ date: '2026-10-01', branded: 'BRANDED', clicks: 4, impressions: 40, position: 1 }]),
        ).toBe(0);
        expect(await store.queryPerformance({ siteId: 'acme', source: 'gsc', range, dimensions: ['branded'] })).toEqual([
          { branded: 'NON_BRANDED', clicks: 6, impressions: 200, ctr: 0.03, position: 9 },
          { branded: 'BRANDED', clicks: 6, impressions: 100, ctr: 0.06, position: 1.6 },
        ]);
        const series = await store.queryPerformance({
          siteId: 'acme',
          source: 'gsc',
          range,
          dimensions: ['date'],
          filters: { branded: 'BRANDED' },
          orderBy: 'date',
          order: 'asc',
        });
        expect(series.map((r) => [r.date, r.clicks])).toEqual([
          ['2026-10-01', 4],
          ['2026-10-02', 2],
        ]);
        // Web search totals are not touched.
        expect((await store.queryPerformance({ siteId: 'acme', source: 'gsc', range, dimensions: [] }))[0]).toMatchObject({
          clicks: 280,
          impressions: 5600,
        });
        await expect(store.queryPerformance({ siteId: 'acme', source: 'gsc', range, dimensions: ['branded', 'query'] })).rejects.toThrow();
        await expect(
          store.queryPerformance({ siteId: 'acme', source: 'gsc', range, dimensions: ['branded', 'appearance'] }),
        ).rejects.toThrow();
      });

      it('stores query and page rows per country and device', async () => {
        await store.writeSearchSegments('acme', [
          {
            date: '2026-10-01',
            kind: 'query',
            key: 'acme shoes',
            country: 'USA',
            device: 'mobile',
            clicks: 5,
            impressions: 50,
            position: 2,
          },
          {
            date: '2026-10-01',
            kind: 'query',
            key: 'running shoes',
            country: 'usa',
            device: 'DESKTOP',
            clicks: 1,
            impressions: 30,
            position: 9,
          },
          {
            date: '2026-10-01',
            kind: 'query',
            key: 'running shoes',
            country: 'deu',
            device: 'MOBILE',
            clicks: 2,
            impressions: 20,
            position: 11,
          },
          { date: '2026-10-01', kind: 'page', key: '/shoes', country: 'usa', device: 'MOBILE', clicks: 6, impressions: 70, position: 3 },
        ]);
        const usa = await store.queryPerformance({
          siteId: 'acme',
          source: 'gsc',
          range,
          dimensions: ['query'],
          filters: { country: 'usa' },
        });
        expect(usa.map((r) => [r.query, r.clicks])).toEqual([
          ['acme shoes', 5],
          ['running shoes', 1],
        ]);
        const byCountry = await store.queryPerformance({
          siteId: 'acme',
          source: 'gsc',
          range,
          dimensions: ['query', 'country'],
          filters: { brand: 'non_brand' },
          orderBy: 'clicks',
        });
        expect(byCountry.map((r) => [r.query, r.country, r.clicks])).toEqual([
          ['running shoes', 'deu', 2],
          ['running shoes', 'usa', 1],
        ]);
        const pages = await store.queryPerformance({ siteId: 'acme', source: 'gsc', range, dimensions: ['page', 'device'] });
        expect(pages).toEqual([{ page: '/shoes', device: 'MOBILE', clicks: 6, impressions: 70, ctr: 0.0857, position: 3 }]);
        await expect(
          store.queryPerformance({ siteId: 'acme', source: 'gsc', range, dimensions: ['query', 'page'], filters: { country: 'usa' } }),
        ).rejects.toThrow();
      });

      it('reports coverage and latest date', async () => {
        expect(await store.latestDate('acme', 'gsc')).toBe('2026-10-14');
        const cov = await store.coverage('acme');
        expect(cov.find((c) => c.source === 'gsc' && c.dataset === 'search')).toMatchObject({
          firstDate: '2026-10-01',
          lastDate: '2026-10-14',
          days: 14,
        });
      });
    });

    it('stores country/device breakdowns', async () => {
      await store.writeBreakdowns('acme', 'gsc', [
        { date: '2026-10-01', country: 'USA', device: 'mobile', clicks: 3, impressions: 30, position: 4 },
        { date: '2026-10-01', country: 'deu', device: 'DESKTOP', clicks: 1, impressions: 10, position: 8 },
      ]);
      const rows = await store.queryPerformance({
        siteId: 'acme',
        source: 'gsc',
        range: { start: '2026-10-01', end: '2026-10-01' },
        dimensions: ['country'],
      });
      expect(rows.map((r) => r.country)).toEqual(['usa', 'deu']);
      const mobile = await store.queryPerformance({
        siteId: 'acme',
        source: 'gsc',
        range: { start: '2026-10-01', end: '2026-10-01' },
        dimensions: [],
        filters: { device: 'mobile' },
      });
      expect(mobile[0]).toMatchObject({ clicks: 3 });
    });

    it('stores crawler, referral, vitals and citation data', async () => {
      await store.writeCrawlerRequests('acme', [
        { date: '2026-10-01', crawler: 'GPTBot', operator: 'OpenAI', purpose: 'training', path: '/a', status: 200, requests: 5 },
        { date: '2026-10-01', crawler: 'ClaudeBot', operator: 'Anthropic', purpose: 'training', path: '/a', status: 404, requests: 2 },
        { date: '2026-10-02', crawler: 'GPTBot', operator: 'OpenAI', purpose: 'training', path: '/b', status: 200, requests: 1 },
      ]);
      const range = { start: '2026-10-01', end: '2026-10-02' };
      const byCrawler = await store.queryCrawlers({ siteId: 'acme', range, groupBy: ['crawler'] });
      expect(byCrawler).toEqual([
        { crawler: 'GPTBot', requests: 6 },
        { crawler: 'ClaudeBot', requests: 2 },
      ]);
      expect(await store.queryCrawlers({ siteId: 'acme', range, groupBy: ['path'], crawler: 'gptbot' })).toEqual([
        { path: '/a', requests: 5 },
        { path: '/b', requests: 1 },
      ]);
      await store.writeWebAnalytics('acme', [
        { date: '2026-10-01', path: '/a', refererHost: 'chatgpt.com', visits: 3, pageViews: 4 },
        { date: '2026-10-01', path: '/a', refererHost: 'google.com', visits: 9, pageViews: 9 },
      ]);
      expect(await store.queryReferrals({ siteId: 'acme', range, refererHosts: ['chatgpt.com'], groupBy: ['path'] })).toEqual([
        { path: '/a', visits: 3, pageViews: 4 },
      ]);
      await store.writeWebVitals('acme', [{ date: '2026-10-01', path: '/a', lcpP75: 2000, inpP75: 150, clsP75: 0.05, samples: 10 }]);
      expect((await store.queryWebVitals('acme', range, 10))[0]).toMatchObject({ page: '/a', lcpP75: 2000, samples: 10 });
      await store.writeAiCitations('acme', [{ date: '2026-10-01', page: '/a', surface: 'bing_copilot', citations: 7 }]);
      expect(await store.queryAiCitations('acme', range, 10)).toEqual([{ page: '/a', value: 7 }]);
    });

    it('keeps search engine crawlers apart from AI crawlers', async () => {
      await store.writeCrawlerRequests('acme', [
        { date: '2026-10-01', crawler: 'GPTBot', operator: 'OpenAI', purpose: 'training', path: '/a', status: 200, requests: 5 },
      ]);
      const rows = [
        { date: '2026-10-01', crawler: 'Googlebot', operator: 'Google', purpose: 'search' as const, path: '/a', status: 200, requests: 9 },
        {
          date: '2026-10-01',
          crawler: 'Googlebot',
          operator: 'Google',
          purpose: 'search' as const,
          path: '/old',
          status: 404,
          requests: 3,
        },
        { date: '2026-10-02', crawler: 'Bingbot', operator: 'Microsoft', purpose: 'search' as const, path: '/a', status: 200, requests: 2 },
      ];
      expect(await store.writeCrawlerRequests('acme', rows, 'search')).toBeGreaterThan(0);
      expect(await store.writeCrawlerRequests('acme', rows, 'search')).toBe(0);
      const range = { start: '2026-10-01', end: '2026-10-02' };
      expect(await store.queryCrawlers({ siteId: 'acme', range, groupBy: ['crawler'] })).toEqual([{ crawler: 'GPTBot', requests: 5 }]);
      expect(await store.queryCrawlers({ siteId: 'acme', kind: 'search', range, groupBy: ['crawler'] })).toEqual([
        { crawler: 'Googlebot', requests: 12 },
        { crawler: 'Bingbot', requests: 2 },
      ]);
      expect(await store.queryCrawlers({ siteId: 'acme', kind: 'search', range, groupBy: ['status'], crawler: 'googlebot' })).toEqual([
        { status: 200, requests: 9 },
        { status: 404, requests: 3 },
      ]);
      const cov = await store.coverage('acme');
      expect(cov.find((c) => c.dataset === 'search_crawlers')).toMatchObject({
        source: 'cloudflare',
        firstDate: '2026-10-01',
        lastDate: '2026-10-02',
      });
    });

    it('tracks index coverage: sitemap URLs, inspections and changes', async () => {
      const u = (path: string) => `https://acme.com${path}`;
      expect(await store.addIndexUrls('acme', [u('/'), u('/a'), u('/b'), u('/c'), u('/a')], '2026-10-01', 10)).toBe(4);
      // Listed again within a week: nothing to write.
      expect(await store.addIndexUrls('acme', [u('/a')], '2026-10-02', 10)).toBe(0);
      const inspection = (url: string, at: string, over: Partial<UrlInspectionInput> = {}): UrlInspectionInput => ({
        url,
        inspectedAt: at,
        verdict: 'PASS',
        coverageState: 'Submitted and indexed',
        indexingState: 'INDEXING_ALLOWED',
        pageFetchState: 'SUCCESSFUL',
        robotsTxtState: 'ALLOWED',
        lastCrawlTime: '2026-09-30T10:00:00Z',
        googleCanonical: url,
        userCanonical: url,
        crawledAs: 'MOBILE',
        richResultsVerdict: null,
        richResultTypes: [],
        richResultIssues: [],
        ...over,
      });
      const day1 = '2026-10-01T05:00:00.000Z';
      await store.writeUrlInspections('acme', [
        inspection(u('/'), day1, {
          richResultsVerdict: 'PASS',
          richResultTypes: ['Breadcrumbs', 'FAQ'],
          richResultIssues: [{ type: 'FAQ', severity: 'WARNING', message: 'Missing field "acceptedAnswer"' }],
        }),
        inspection(u('/a'), day1, { verdict: 'NEUTRAL', coverageState: 'Crawled - currently not indexed', googleCanonical: null }),
        inspection(u('/b'), day1, { verdict: 'FAIL', coverageState: 'Soft 404', pageFetchState: 'SOFT_404' }),
        // Not tracked (not in a sitemap): ignored.
        inspection(u('/elsewhere'), day1),
      ]);
      // Never inspected first, then the oldest inspections.
      expect(await store.listUrlsToInspect('acme', '2026-10-08T00:00:00.000Z', 2)).toEqual([u('/c'), u('/')]);
      expect(await store.listUrlsToInspect('acme', '2026-10-01T00:00:00.000Z', 10)).toEqual([u('/c')]);

      // A week later: /a got indexed, /b failed to inspect (its last state is kept).
      const day8 = '2026-10-08T05:00:00.000Z';
      await store.writeUrlInspections('acme', [
        inspection(u('/a'), day8),
        { ...inspection(u('/b'), day8), error: 'gsc: HTTP 400: URL is not in the property' },
      ]);
      const all = await store.indexCoverage({ siteId: 'acme', changedSince: '2026-10-05T00:00:00.000Z', limit: 10 });
      expect(all.totals).toMatchObject({ urls: 4, inspected: 3, errors: 1, oldestInspectedAt: day1, newestInspectedAt: day8 });
      expect(all.states).toEqual(
        expect.arrayContaining([
          { verdict: 'PASS', coverageState: 'Submitted and indexed', urls: 2 },
          { verdict: 'FAIL', coverageState: 'Soft 404', urls: 1 },
          { verdict: 'PENDING', coverageState: null, urls: 1 },
        ]),
      );
      expect(all.richResults).toEqual({
        verdicts: [{ verdict: 'PASS', urls: 1 }],
        types: [
          { type: 'Breadcrumbs', urls: 1, urlsWithIssues: 0 },
          { type: 'FAQ', urls: 1, urlsWithIssues: 1 },
        ],
        issues: [{ type: 'FAQ', severity: 'WARNING', message: 'Missing field "acceptedAnswer"', urls: 1 }],
      });
      // Problems first, then URLs not inspected yet, then indexed ones.
      expect(all.urls.map((r) => r.url)).toEqual([u('/b'), u('/c'), u('/'), u('/a')]);
      expect(all.urls[0]).toMatchObject({ coverageState: 'Soft 404', error: 'gsc: HTTP 400: URL is not in the property' });
      expect(all.urls[2]).toMatchObject({
        richResultTypes: ['Breadcrumbs', 'FAQ'],
        richResultIssues: [{ type: 'FAQ', severity: 'WARNING' }],
      });
      expect(all.changes).toEqual([
        { url: u('/a'), from: 'Crawled - currently not indexed', to: 'Submitted and indexed', changedAt: day8 },
      ]);

      const notIndexed = await store.indexCoverage({ siteId: 'acme', coverageState: 'soft', changedSince: day8, limit: 10 });
      expect(notIndexed.urls.map((r) => r.url)).toEqual([u('/b')]);
      const pending = await store.indexCoverage({ siteId: 'acme', verdict: 'PENDING', changedSince: day8, limit: 10 });
      expect(pending.urls.map((r) => r.url)).toEqual([u('/c')]);
      const rich = await store.indexCoverage({ siteId: 'acme', richResultIssues: true, changedSince: day8, limit: 10 });
      expect(rich.urls.map((r) => r.url)).toEqual([u('/')]);

      // A week later the sitemaps list all but /c: the others are seen again, /c is dropped after the grace period.
      expect(await store.addIndexUrls('acme', [u('/'), u('/a'), u('/b')], '2026-10-08', 10)).toBe(3);
      expect(await store.pruneIndexUrls('acme', '2026-10-01')).toBe(0);
      expect(await store.pruneIndexUrls('acme', '2026-10-02')).toBe(1);
      const left = await store.indexCoverage({ siteId: 'acme', changedSince: day8, limit: 10 });
      expect(left.urls.map((r) => [r.url, r.firstSeen, r.lastSeen]).sort()).toEqual([
        [u('/'), '2026-10-01', '2026-10-08'],
        [u('/a'), '2026-10-01', '2026-10-08'],
        [u('/b'), '2026-10-01', '2026-10-08'],
      ]);
    });

    it('never tracks more index coverage URLs than the cap', async () => {
      const urls = Array.from({ length: 8 }, (_, i) => `https://acme.com/p${i}`);
      expect(await store.addIndexUrls('acme', urls.slice(0, 5), '2026-10-01', 4)).toBe(4);
      // New URLs wait until old ones are dropped; known ones are still seen.
      expect(await store.addIndexUrls('acme', urls.slice(3), '2026-10-09', 4)).toBe(1);
      expect((await store.indexCoverage({ siteId: 'acme', changedSince: '2026-10-01', limit: 10 })).totals.urls).toBe(4);
      expect(await store.pruneIndexUrls('acme', '2026-10-02')).toBe(3);
      expect(await store.addIndexUrls('acme', urls.slice(3), '2026-10-10', 4)).toBe(3);
      const cov = await store.indexCoverage({ siteId: 'acme', changedSince: '2026-10-01', limit: 10 });
      expect(cov.urls.map((r) => r.url).sort()).toEqual(urls.slice(3, 7));
    });

    it('replaces crawl issue and sitemap snapshots', async () => {
      await store.replaceCrawlIssues('acme', 'bing', [{ url: 'https://acme.com/x', issue: 'Code4xx', httpCode: 404 }]);
      await store.replaceCrawlIssues('acme', 'bing', [{ url: 'https://acme.com/y', issue: 'Code5xx', httpCode: 500 }]);
      expect((await store.listCrawlIssues('acme', 'bing', 10)).map((i) => i.url)).toEqual(['https://acme.com/y']);
      await store.replaceSitemaps('acme', 'gsc', [
        { path: 'https://acme.com/sitemap.xml', errors: 0, warnings: 1, submitted: 10, indexed: null },
      ]);
      expect(await store.listSitemaps('acme', 'gsc')).toEqual([
        {
          path: 'https://acme.com/sitemap.xml',
          lastSubmitted: null,
          lastDownloaded: null,
          isPending: false,
          errors: 0,
          warnings: 1,
          submitted: 10,
          indexed: null,
        },
      ]);
    });

    it('stores dashboard-managed site configs', async () => {
      await store.saveSiteConfig({ id: 'blog', domain: 'blog.example.com', gscProperty: 'sc-domain:example.com' });
      await store.saveSiteConfig({ id: 'blog', domain: 'blog.example.com', bingSiteUrl: 'https://blog.example.com/' });
      await store.saveSiteConfig({
        id: 'shop',
        domain: 'shop.example.com',
        cloudflareZoneId: 'zone2',
        webAnalyticsSiteTag: 'tag2',
        cloudflareAccountId: 'acct2',
        brandRegex: 'shop',
      });
      expect(await store.listSiteConfigs()).toEqual([
        { id: 'blog', domain: 'blog.example.com', bingSiteUrl: 'https://blog.example.com/' },
        {
          id: 'shop',
          domain: 'shop.example.com',
          cloudflareZoneId: 'zone2',
          webAnalyticsSiteTag: 'tag2',
          cloudflareAccountId: 'acct2',
          brandRegex: 'shop',
        },
      ]);
      expect(await store.deleteSiteConfig('blog')).toBe(true);
      expect(await store.deleteSiteConfig('blog')).toBe(false);
      expect((await store.listSiteConfigs()).map((s) => s.id)).toEqual(['shop']);
    });

    it('records sync runs', async () => {
      const id = await store.startSyncRun({ startedAt: '2026-10-01T00:00:00.000Z', trigger: 'manual', status: 'running', rowsWritten: 0 });
      await store.finishSyncRun(id, { status: 'ok', rowsWritten: 5, finishedAt: '2026-10-01T00:00:01.000Z', details: [] });
      const [run] = await store.listSyncRuns(1);
      expect(run).toMatchObject({ id, status: 'ok', rowsWritten: 5, trigger: 'manual' });
    });

    it('reclassifies brand queries when the regex changes', async () => {
      await store.writeSearchFacts('acme', 'gsc', [
        { date: '2026-10-01', kind: 'query_page', query: 'widget', page: '/', clicks: 1, impressions: 1 },
      ]);
      expect(await store.listQueriesForBrandClassification('acme', 'v1', 10)).toHaveLength(1);
      const q = await store.listQueriesForBrandClassification('acme', 'v1', 10);
      await store.setBrandFlags(
        'acme',
        'v1',
        q.map((x) => ({ id: x.id, isBrand: false })),
      );
      expect(await store.listQueriesForBrandClassification('acme', 'v1', 10)).toHaveLength(0);
      expect(await store.listQueriesForBrandClassification('acme', 'v2', 10)).toHaveLength(1);
    });

    it('sets brand and non-brand flags in one call, only for the given site', async () => {
      const texts = Array.from({ length: 1_200 }, (_, i) => (i % 3 === 0 ? `acme ${i}` : `widget ${i}`));
      await store.writeSearchFacts(
        'acme',
        'gsc',
        texts.map((query) => ({ date: '2026-10-01', kind: 'query_page' as const, query, page: '/', clicks: 1, impressions: 1 })),
      );
      await store.writeSearchFacts('shop', 'gsc', [
        { date: '2026-10-01', kind: 'query_page', query: 'acme 0', page: '/', clicks: 1, impressions: 1 },
      ]);
      const acme = await store.listQueriesForBrandClassification('acme', 'v1', 5_000);
      const [shop] = await store.listQueriesForBrandClassification('shop', 'v1', 10);
      expect(acme).toHaveLength(1_200);
      // More ids than one statement takes; the other site's id rides along and must be left alone.
      await store.setBrandFlags('acme', 'v1', [
        ...acme.map((q) => ({ id: q.id, isBrand: q.text.startsWith('acme') })),
        { id: shop!.id, isBrand: true },
      ]);
      expect(await store.listQueriesForBrandClassification('acme', 'v1', 5_000)).toHaveLength(0);
      expect(await store.listQueriesForBrandClassification('shop', 'v1', 10)).toHaveLength(1);
      const rows = await store.queryPerformance({
        siteId: 'acme',
        source: 'gsc',
        range: { start: '2026-10-01', end: '2026-10-01' },
        dimensions: ['query'],
        filters: { brand: 'brand' },
        limit: 5_000,
      });
      expect(rows).toHaveLength(400);
      expect(rows.every((r) => r.query?.startsWith('acme'))).toBe(true);
    });

    describe('analysis on top of the store', () => {
      beforeEach(async () => {
        const facts: SearchFactInput[] = [];
        for (let w = 0; w < 16; w++) {
          for (let d = 0; d < 7; d++) {
            const date = addDays('2026-07-06', w * 7 + d);
            const decaying = w < 8 ? 30 : 4;
            facts.push({ date, kind: 'total', clicks: 100, impressions: 3000, position: 8 });
            facts.push({
              date,
              kind: 'query_page',
              query: 'best widgets',
              page: '/widgets',
              clicks: decaying,
              impressions: 300,
              position: 4,
            });
            facts.push({ date, kind: 'query_page', query: 'cheap widgets', page: '/widgets', clicks: 1, impressions: 200, position: 11 });
            facts.push({
              date,
              kind: 'query_page',
              query: 'cheap widgets',
              page: '/blog/cheap',
              clicks: 1,
              impressions: 150,
              position: 13,
            });
            facts.push({ date, kind: 'query_page', query: 'widget review', page: '/review', clicks: 0, impressions: 120, position: 2 });
          }
        }
        await store.writeSearchFacts('acme', 'gsc', facts);
      });
      const ctx = () => ({ store, config: config(), clients: {} as SourceClients });

      it('compares periods', async () => {
        const res = await comparePeriods(ctx(), { days: 28 });
        expect(res.current.range.end).toBe('2026-10-25');
        expect(res.losers.length + res.gainers.length).toBeGreaterThanOrEqual(0);
        expect(res.current.clicks).toBe(2800);
      });

      it('finds quick wins at positions 8-20', async () => {
        const res = await findQuickWins(ctx(), { days: 28 });
        expect(res.quickWins.map((w) => w.query)).toEqual(['cheap widgets']);
        expect(res.quickWins[0]!.page).toBe('/widgets');
      });

      it('finds cannibalization', async () => {
        const res = await findCannibalization(ctx(), { days: 28 });
        expect(res.issues.map((i) => i.query)).toEqual(['cheap widgets']);
        expect(res.issues[0]!.pages).toHaveLength(2);
      });

      it('finds CTR anomalies', async () => {
        const res = await findCtrAnomalies(ctx(), { days: 28 });
        expect(res.anomalies.map((a) => a.query)).toContain('widget review');
      });

      it('finds content decay', async () => {
        const res = await findContentDecay(ctx(), { weeks: 16 });
        expect(res.decaying.map((d) => d.page)).toEqual(['/widgets']);
      });

      it('queries performance with brand notes', async () => {
        const res = await queryPerformance(ctx(), { dimensions: ['query'], brand: 'non_brand', days: 7 });
        expect(res.rows.length).toBe(3);
        expect(res.notes.join(' ')).toMatch(/anonymized/);
      });
    });

    describe('sync', () => {
      const NOW = new Date('2026-10-20T04:00:00Z');
      /** Every day of a request, both ends included: the mocks answer a range with one row per day, like the real APIs. */
      const daysOf = (start: string, end: string) => {
        const out: string[] = [];
        for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
        return out;
      };
      const clients = (): SourceClients => ({
        gsc: {
          async searchAnalytics(req) {
            const days = daysOf(req.startDate, req.endDate);
            const type = req.type ?? 'web';
            // Image search has data like web search, Discover and multimodal search have pages without
            // positions, the others nothing.
            const pageOnly = type === 'discover' || type === 'webMultimodal';
            if (type !== 'web' && type !== 'image' && !pageOnly) return [];
            const dims = req.dimensions;
            // Generative AI data: totals and pages, without positions; part of the search type's traffic.
            if (req.scope === 'generativeAi') {
              const ai = days.map((d) =>
                dims.length === 1
                  ? { keys: [d], clicks: 2, impressions: 40, ctr: 0.05, position: 0 }
                  : { keys: [d, 'https://acme.com/widgets?utm=ai'], clicks: 1, impressions: 20, ctr: 0.05, position: 0 },
              );
              const start = req.startRow ?? 0;
              return ai.slice(start, start + req.rowLimit);
            }
            const row = (keys: string[], clicks: number, impressions: number, position: number) => ({
              keys,
              clicks,
              impressions,
              ctr: clicks / impressions,
              position: pageOnly ? 0 : position,
            });
            const rows =
              dims[1] === 'brandedClassification'
                ? days.flatMap((d) => [row([d, 'BRANDED'], 3, 30, 2), row([d, 'NON_BRANDED'], 7, 70, 6)])
                : dims[0] === 'searchAppearance'
                  ? [row(['VIDEO'], 20, 200, 4), row(['REVIEW_SNIPPET'], 6, 90, 6)]
                  : req.searchAppearance
                    ? days.map((d) => row([d], req.searchAppearance === 'VIDEO' ? 2 : 1, 20, req.searchAppearance === 'VIDEO' ? 4 : 6))
                    : dims.length === 1
                      ? days.map((d) => row([d], 10, 100, 5))
                      : dims.length === 4
                        ? days.map((d) =>
                            row([d, dims[1] === 'query' ? 'acme widgets' : 'https://acme.com/widgets', 'usa', 'MOBILE'], 4, 40, 3),
                          )
                        : dims.includes('country')
                          ? days.map((d) => row([d, 'usa', 'MOBILE'], 10, 100, 5))
                          : dims.length === 2
                            ? days.map((d) => row([d, 'https://acme.com/widgets'], 3, 30, 0))
                            : days.map((d) => row([d, 'acme widgets', 'https://acme.com/widgets?ref=x'], 9, 80, 3));
            const from = req.startRow ?? 0;
            return rows.slice(from, from + req.rowLimit);
          },
          async listSitemaps() {
            return [{ path: 'https://acme.com/sitemap.xml', errors: 0, warnings: 0 }];
          },
          async submitSitemap() {},
          async inspectUrl() {
            throw new Error('not used');
          },
          async listProperties() {
            return [{ siteUrl: 'sc-domain:acme.com', permissionLevel: 'siteRestrictedUser' }];
          },
        },
        bing: {
          async getQueryStats() {
            return [{ date: '2026-10-12', query: 'widgets', clicks: 2, impressions: 20, avgImpressionPosition: 4 }];
          },
          async getPageStats() {
            return [{ date: '2026-10-12', page: 'https://acme.com/widgets', clicks: 2, impressions: 20, avgImpressionPosition: 4 }];
          },
          async getRankAndTrafficStats() {
            return [{ date: '2026-10-18', clicks: 3, impressions: 30 }];
          },
          async getCrawlIssues() {
            return [];
          },
          async getUserSites() {
            return [{ url: 'https://acme.com/', verified: true }];
          },
        },
        cloudflare: {
          async crawlerRequests(_zone, range, patterns) {
            return {
              complete: true,
              rows: daysOf(range.start, range.end).map((date) => ({
                date,
                userAgent: patterns.includes('Googlebot')
                  ? 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'
                  : 'Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)',
                host: 'acme.com',
                path: '/widgets',
                status: 200,
                requests: 4,
              })),
            };
          },
          async webAnalytics(_a, _t, range) {
            return {
              complete: true,
              rows: daysOf(range.start, range.end).map((date) => ({
                date,
                host: 'www.acme.com',
                path: '/widgets',
                refererHost: 'chatgpt.com',
                visits: 2,
                pageViews: 3,
              })),
            };
          },
          async webVitals(_a, _t, range) {
            return {
              complete: true,
              rows: daysOf(range.start, range.end).map((date) => ({
                date,
                host: 'acme.com',
                path: '/widgets',
                lcpP75: 1800,
                inpP75: 100,
                clsP75: 0.01,
                samples: 5,
              })),
            };
          },
          async verifyToken() {
            return { active: true };
          },
        },
      });

      // The mock clients need no pacing between calls.
      const sync = (store: Store, opts: Omit<SyncContext, 'store'>) => runSync({ store, pacing: {}, ...opts });

      it('syncs every source, then backfills, within budgets', async () => {
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '1' });
        const run = await sync(store, { config: cfg, clients: clients(), trigger: 'manual', now: NOW, timeBudgetMs: 60_000 });
        expect(run.status).toBe('ok');
        expect(run.rowsWritten).toBeGreaterThan(0);
        expect(await store.latestDate('acme', 'gsc')).toBe('2026-10-19');
        const pages = await store.queryPerformance({
          siteId: 'acme',
          source: 'gsc',
          range: { start: '2026-10-19', end: '2026-10-19' },
          dimensions: ['page'],
        });
        expect(pages[0]!.page).toBe('/widgets');
        // Backfill walked back one month.
        const cov = await store.coverage('acme');
        expect(cov.find((c) => c.source === 'gsc')!.firstDate).toBe('2026-09-20');
        const funnel = await geoFunnel({ store, config: cfg }, { start: '2026-10-01', end: '2026-10-19' });
        expect(funnel.pages[0]).toMatchObject({ page: '/widgets' });
        expect(funnel.totals.crawled).toBeGreaterThan(0);
        expect(funnel.totals.aiVisits).toBeGreaterThan(0);
        const crawlers = await aiCrawlers({ store, config: cfg }, { start: '2026-10-01', end: '2026-10-19' });
        expect(crawlers.rows).toEqual([expect.objectContaining({ crawler: 'GPTBot' })]);
        const engines = await searchCrawlers(
          { store, config: cfg },
          { start: '2026-10-01', end: '2026-10-19', groupBy: ['crawler', 'purpose'] },
        );
        expect(engines.rows).toEqual([{ crawler: 'Googlebot', purpose: 'search', requests: 76 }]);

        // Everything is in: the progress report says so.
        const progress = await syncProgress({ store, config: cfg, clients: clients(), now: () => NOW });
        expect(progress.phase).toBe('done');
        expect(progress.summary).toEqual({
          sites: 1,
          sitesWithRecentData: 1,
          apps: 0,
          appsWithRecentData: 0,
          historyPercent: 100,
          issues: 0,
        });
        const byDataset = Object.fromEntries(progress.sites[0]!.datasets.map((d) => [d.dataset, d]));
        expect(byDataset.gsc).toMatchObject({ state: 'done', from: '2026-09-20', target: '2026-09-20' });
        expect(byDataset.bing).toMatchObject({ state: 'done', percent: 100 });
        expect(byDataset.ai_crawlers).toMatchObject({ state: 'done', from: '2026-09-20', target: '2026-09-20' });
        expect(byDataset.search_crawlers).toMatchObject({ state: 'done', from: '2026-09-20', target: '2026-09-20' });
        expect(byDataset.web_analytics).toMatchObject({ state: 'done', from: '2026-07-22', target: '2026-07-22' });

        // A second pass the same day has nothing due.
        const again = await sync(store, { config: cfg, clients: clients(), trigger: 'cron', now: NOW });
        expect(again.status).toBe('skipped');
        expect(again.rowsWritten).toBe(0);
      });

      it('stops at the call budget and resumes later', async () => {
        // The whole first sync of this site takes 14 calls (whole ranges per request); 5 is the smallest budget.
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '5', GSC_BACKFILL_MONTHS: '0' });
        const first = await sync(store, { config: cfg, clients: clients(), trigger: 'cron', now: NOW });
        expect(first.status).toBe('partial');
        for (let i = 0; i < 40; i++) {
          const r = await sync(store, { config: cfg, clients: clients(), trigger: 'cron', now: NOW });
          if (r.status === 'skipped') break;
        }
        const last = await sync(store, { config: cfg, clients: clients(), trigger: 'cron', now: NOW });
        expect(last.status).toBe('skipped');
        expect(await store.latestDate('acme', 'bing')).toBe('2026-10-18');
      });

      it('counts what the database bills against the daily write budget', async () => {
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '1' });
        // Counters of earlier days are dropped by the first pass of a day.
        await store.setMeta(syncKeys.writes('2026-10-18'), '5');
        await store.setMeta(syncKeys.writes('2026-10-19'), '7');
        const billedBefore = store.billedRowsWritten?.();
        const run = await sync(store, { config: cfg, clients: clients(), trigger: 'manual', now: NOW, timeBudgetMs: 60_000 });
        const counted = Number(await store.getMeta(syncKeys.writes('2026-10-20')));
        if (billedBefore === undefined) {
          expect(counted).toBe(run.rowsWritten);
        } else {
          // Index entries count too: more than the rows the run reports, never more than was billed.
          expect(counted).toBeGreaterThan(run.rowsWritten);
          expect(counted).toBeLessThanOrEqual(store.billedRowsWritten!() - billedBefore);
        }
        expect(Object.keys(await store.listMeta(syncKeys.writes('')))).toEqual([syncKeys.writes('2026-10-20')]);
      });

      it('counts the writes of a pass that fails halfway', async () => {
        const cfg = config({ GSC_BACKFILL_MONTHS: '1' });
        let started = 0;
        const failing = new Proxy(store, {
          get(target, prop) {
            if (prop === 'setMeta')
              return async (key: string, value: string) => {
                if (key === 'sync:inflight' && ++started > 3) throw new Error('boom');
                await target.setMeta(key, value);
              };
            const v = Reflect.get(target, prop, target) as unknown;
            return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
          },
        });
        await expect(sync(failing, { config: cfg, clients: clients(), trigger: 'manual', now: NOW })).rejects.toThrow('boom');
        expect(Number(await store.getMeta(syncKeys.writes('2026-10-20')))).toBeGreaterThan(0);
        expect((await store.listSyncRuns(1))[0]).toMatchObject({ status: 'error', message: 'boom' });
      });

      it('leaves history and brand flags for the next day once the write budget is spent', async () => {
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '1', SYNC_DAILY_WRITE_BUDGET: '1000' });
        await store.setMeta(syncKeys.writes('2026-10-20'), '1000');
        const run = await sync(store, { config: cfg, clients: clients(), trigger: 'cron', now: NOW });
        expect(run.message).toMatch(/daily write budget reached/);
        // The latest days synced; history did not start.
        expect((await store.coverage('acme')).find((c) => c.source === 'gsc')).toMatchObject({ firstDate: '2026-10-16' });
        expect(await store.listQueriesForBrandClassification('acme', brandRegexFor(cfg, cfg.sites[0]!) ?? '', 10)).not.toEqual([]);
      });

      it('runs one sync pass at a time', async () => {
        const at = '2026-10-20T04:00:00.000Z';
        const later = '2026-10-20T04:10:00.000Z';
        expect(await store.acquireLease('sync', 'a', '2026-10-20T04:07:00.000Z', at)).toBe(true);
        expect(await store.acquireLease('sync', 'b', '2026-10-20T04:07:00.000Z', at)).toBe(false);
        // The holder may extend its own lease; anyone may take one that expired.
        expect(await store.acquireLease('sync', 'a', '2026-10-20T04:08:00.000Z', at)).toBe(true);
        expect(await store.acquireLease('sync', 'b', '2026-10-20T04:17:00.000Z', later)).toBe(true);
        // Only the holder releases it.
        await store.releaseLease('sync', 'a');
        expect(await store.acquireLease('sync', 'c', '2026-10-20T04:17:00.000Z', later)).toBe(false);
        await store.releaseLease('sync', 'b');

        // A pass that finds another one running does nothing; once that one is done, passes run again.
        expect(await store.acquireLease('sync', 'other', '2026-10-20T04:07:00.000Z', NOW.toISOString())).toBe(true);
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '0' });
        const blocked = await sync(store, { config: cfg, clients: clients(), trigger: 'manual', now: NOW });
        expect(blocked).toMatchObject({ status: 'skipped', rowsWritten: 0 });
        expect(blocked.message).toMatch(/Another sync pass is running/);
        expect(await store.latestDate('acme', 'gsc')).toBeNull();
        await store.releaseLease('sync', 'other');
        const run = await sync(store, { config: cfg, clients: clients(), trigger: 'manual', now: NOW });
        expect(run.rowsWritten).toBeGreaterThan(0);
        // The pass gave its lease back.
        expect(await store.acquireLease('sync', 'next', '2026-10-20T04:07:00.000Z', NOW.toISOString())).toBe(true);
        await store.releaseLease('sync', 'next');

        // A pass the runtime stopped never gives its lease back. Its last unit may have run long past
        // the time budget, so the lease holds for 14 minutes, and the next cron pass still runs.
        const killed = Object.create(store) as Store;
        killed.releaseLease = async () => undefined;
        const minutes = (m: number) => new Date(NOW.getTime() + m * 60_000);
        await sync(killed, { config: cfg, clients: clients(), trigger: 'manual', now: NOW });
        const held = /Another sync pass is running/;
        expect((await sync(store, { config: cfg, clients: clients(), trigger: 'manual', now: minutes(13) })).message).toMatch(held);
        expect((await sync(store, { config: cfg, clients: clients(), trigger: 'cron', now: minutes(15) })).message ?? '').not.toMatch(held);
      });

      it('records failures without stopping other sources', async () => {
        const c = clients();
        c.bing!.getQueryStats = async () => {
          throw new Error('HTTP 401 apikey=SECRET123');
        };
        const run = await sync(store, {
          config: config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '0' }),
          clients: c,
          trigger: 'manual',
          now: NOW,
        });
        expect(run.status).toBe('partial');
        const failed = run.details!.find((d) => d.task === 'bing.queries')!;
        expect(failed.status).toBe('error');
        expect(failed.message).not.toContain('SECRET123');
        expect(await store.latestDate('acme', 'gsc')).toBe('2026-10-19');
      });

      it('gives every site its latest days before any history', async () => {
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '30', GSC_BACKFILL_MONTHS: '2' }, [SITE, SITE_2]);
        const first = await sync(store, { config: cfg, clients: clients(), trigger: 'cron', now: NOW });
        expect(first.status).toBe('partial');
        // Round-robin over sites: both have their four most recent GSC days after one run.
        for (const id of ['acme', 'beta']) {
          const cov = (await store.coverage(id)).find((c) => c.source === 'gsc')!;
          expect(cov).toMatchObject({ firstDate: '2026-10-16', lastDate: '2026-10-19', days: 4 });
        }
        for (let i = 0; i < 6; i++) await sync(store, { config: cfg, clients: clients(), trigger: 'cron', now: NOW });
        // History runs newest first across sites and sources, so both sites move back together.
        const cursors = await store.listMeta('gsc:backfill:');
        const [a, b] = [cursors['gsc:backfill:acme']!, cursors['gsc:backfill:beta']!];
        expect(a < '2026-10-16').toBe(true);
        expect(Math.abs(Date.parse(a) - Date.parse(b))).toBeLessThanOrEqual(86_400_000);
        // Cloudflare looks back newest first too, and never past its window.
        const cf = await store.listMeta('cf:');
        expect(cf['cf:crawlers:acme']).toBe('2026-10-19');
        expect(cf['cf:crawlers:from:acme']! < '2026-10-19').toBe(true);
        expect(cf['cf:crawlers:from:acme']! >= '2026-09-20').toBe(true);
      });

      it('pauses a rate-limited source for every site and keeps the others going', async () => {
        const c = clients();
        let bingCalls = 0;
        const throttled = async (): Promise<never> => {
          bingCalls++;
          throw new SourceError('bing', 400, 'HTTP 400: rate limited by Bing (ThrottleUser)', { rateLimited: true });
        };
        c.bing!.getRankAndTrafficStats = throttled;
        c.bing!.getQueryStats = throttled;
        c.bing!.getPageStats = throttled;
        c.bing!.getCrawlIssues = throttled;
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '0' }, [searchOnly(SITE), searchOnly(SITE_2)]);
        const run = await sync(store, { config: cfg, clients: c, trigger: 'cron', now: NOW });
        expect(bingCalls).toBe(1);
        expect(run.status).toBe('partial');
        expect(run.details!.some((d) => d.status === 'error')).toBe(false);
        expect(run.message).toMatch(/Bing is paused until 04:30 UTC/);
        expect(await store.latestDate('acme', 'gsc')).toBe('2026-10-19');
        expect(await store.latestDate('beta', 'gsc')).toBe('2026-10-19');
        const backoff = JSON.parse((await store.getMeta(syncKeys.backoff))!) as BackoffMap;
        expect(backoff['source:bing']).toMatchObject({ failures: 1, until: '2026-10-20T04:30:00.000Z' });

        // Still paused: the cron makes no Bing calls.
        const later = new Date('2026-10-20T04:15:00Z');
        const again = await sync(store, { config: cfg, clients: c, trigger: 'cron', now: later });
        expect(bingCalls).toBe(1);
        expect(again.status).toBe('skipped');
        expect(again.message).toMatch(/Bing is paused/);
        const report = await syncProgress({ store, config: cfg, clients: c, now: () => later });
        expect(report.paused).toEqual([expect.objectContaining({ source: 'bing', until: '2026-10-20T04:30:00.000Z' })]);
        expect(report.sites[0]!.datasets.find((d) => d.dataset === 'bing')!.state).toBe('paused');
        // A paused source does not hold the sites back: their other datasets are in.
        expect(report.sites.map((s) => s.phase)).toEqual(['done', 'done']);
        expect(report.summary.sitesWithRecentData).toBe(2);

        // "Sync now" tries the paused source once; throttled again, the pause doubles.
        await sync(store, { config: cfg, clients: c, trigger: 'manual', now: new Date('2026-10-20T04:20:00Z') });
        expect(bingCalls).toBe(2);
        const longer = JSON.parse((await store.getMeta(syncKeys.backoff))!) as BackoffMap;
        expect(longer['source:bing']).toMatchObject({ failures: 2, until: '2026-10-20T05:20:00.000Z' });

        // "Sync now" again once Bing answers: the pause is cleared and Bing syncs, at most 8 calls per run.
        const recovered = await sync(store, { config: cfg, clients: clients(), trigger: 'manual', now: new Date('2026-10-20T05:00:00Z') });
        expect(recovered.details!.filter((d) => d.source === 'bing' && d.status === 'ok').length).toBe(8);
        expect(await store.getMeta(syncKeys.backoff)).toBeNull();
        expect(await store.latestDate('beta', 'bing')).toBe('2026-10-18');
      });

      it('makes one call to a throttling source on Sync now, then honors the pause it set', async () => {
        const c = clients();
        let bingCalls = 0;
        c.bing!.getRankAndTrafficStats = async (): Promise<never> => {
          bingCalls++;
          throw new SourceError('bing', 400, 'HTTP 400: rate limited by Bing (ThrottleIP)', { rateLimited: true });
        };
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '0' }, [searchOnly(SITE), searchOnly(SITE_2)]);
        await sync(store, { config: cfg, clients: c, trigger: 'manual', now: NOW });
        expect(bingCalls).toBe(1);
        const backoff = JSON.parse((await store.getMeta(syncKeys.backoff))!) as BackoffMap;
        expect(backoff['source:bing']).toMatchObject({ failures: 1, until: '2026-10-20T04:30:00.000Z' });
      });

      it('spends one call on a range without Search Console data, and three on a range with data', async () => {
        const c = clients();
        const calls: string[] = [];
        const searchAnalytics = c.gsc!.searchAnalytics.bind(c.gsc);
        c.gsc!.searchAnalytics = async (req) => {
          calls.push(`${req.startDate}..${req.endDate}`);
          // A new site: Search Console has nothing before Sep 16.
          return (await searchAnalytics(req)).filter((r) => r.keys[0]! >= '2026-09-16');
        };
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '2' }, [
          { id: 'acme', domain: 'acme.com', gscProperty: 'sc-domain:acme.com' },
        ]);
        const run = await sync(store, { config: cfg, clients: c, trigger: 'cron', now: NOW });
        expect(run.status).toBe('ok');
        // The latest 4 days, then two months back in 30-day requests; the empty one stops after the totals.
        expect(calls).toEqual([
          ...Array(3).fill('2026-10-16..2026-10-19'),
          ...Array(3).fill('2026-09-16..2026-10-15'),
          '2026-08-20..2026-09-15',
        ]);
        expect((await store.coverage('acme')).find((x) => x.source === 'gsc')).toMatchObject({ firstDate: '2026-09-16', days: 34 });
        expect(await store.getMeta('gsc:backfill:acme')).toBe('2026-08-20');
      });

      it('asks Search Console again during the day for a newer day, and right away on Sync now', async () => {
        const c = clients();
        let calls: string[] = [];
        // Search Console has published days up to `upTo`; it adds one at no fixed hour.
        let upTo = '2026-10-17';
        const searchAnalytics = c.gsc!.searchAnalytics.bind(c.gsc);
        c.gsc!.searchAnalytics = async (req) => {
          const web = (req.type ?? 'web') === 'web' && !req.scope && !req.searchAppearance && req.dimensions[1] !== 'brandedClassification';
          calls.push(`${web ? 'web' : 'other'} ${req.startDate}..${req.endDate}`);
          return (await searchAnalytics(req)).filter((r) => r.keys[0]! <= upTo || !/^\d{4}-/.test(r.keys[0]!));
        };
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '0', GSC_SEARCH_TYPES: 'image' }, [
          { id: 'acme', domain: 'acme.com', gscProperty: 'sc-domain:acme.com' },
        ]);
        const at = (time: string) => new Date(`2026-10-20T${time}:00Z`);
        const cron = (time: string) => sync(store, { config: cfg, clients: c, trigger: 'cron', now: at(time) });
        const webCalls = () => calls.filter((x) => x.startsWith('web '));

        await cron('04:00');
        expect(await store.latestDate('acme', 'gsc')).toBe('2026-10-17');

        // Within two hours of the last check, a scheduled pass does not ask again.
        calls = [];
        upTo = '2026-10-18';
        await cron('05:45');
        expect(calls).toEqual([]);
        expect(await store.latestDate('acme', 'gsc')).toBe('2026-10-17');

        // Two hours on, it asks for the days after the newest one it has.
        await cron('06:00');
        expect(webCalls()).toEqual(Array(3).fill('web 2026-10-18..2026-10-19'));
        expect(await store.latestDate('acme', 'gsc')).toBe('2026-10-18');

        // The other datasets follow the new day on the next pass, without asking on their own before.
        calls = [];
        await cron('06:15');
        expect(webCalls()).toEqual([]);
        expect(calls.length).toBeGreaterThan(0);
        expect(calls.every((x) => x.endsWith(' 2026-10-18..2026-10-18'))).toBe(true);
        calls = [];
        await cron('06:30');
        expect(calls).toEqual([]);

        // Sync now asks right away, whenever the last check was.
        upTo = '2026-10-19';
        const manual = await sync(store, { config: cfg, clients: c, trigger: 'manual', now: at('06:40') });
        expect(manual.rowsWritten).toBeGreaterThan(0);
        expect(webCalls()).toEqual(Array(3).fill('web 2026-10-19..2026-10-19'));
        expect(await store.latestDate('acme', 'gsc')).toBe('2026-10-19');

        // Once yesterday is in, nothing is asked until the next day.
        calls = [];
        await cron('06:45');
        calls = [];
        await cron('12:00');
        expect(calls).toEqual([]);

        // A site whose newest day is long gone asks only for the days the day's increment covered.
        upTo = '2026-01-01';
        await store.setMeta(
          'gsc:daily:acme:progress',
          JSON.stringify({ day: '2026-10-20', pending: [], ready: true, through: '2026-10-19', checkedAt: '2026-10-20T04:00:00Z' }),
        );
        const dormant = Object.create(store) as Store;
        dormant.latestDate = async () => '2025-06-01';
        calls = [];
        await sync(dormant, { config: cfg, clients: c, trigger: 'manual', now: at('13:00') });
        expect(webCalls()).toEqual(['web 2026-10-16..2026-10-19']);
      });

      it('splits a Search Console range with more rows than fit, keeping GSC_ROWS_PER_DAY per day', async () => {
        const c = clients();
        const searchAnalytics = c.gsc!.searchAnalytics.bind(c.gsc);
        c.gsc!.searchAnalytics = async (req) => {
          if (!req.dimensions.includes('query')) return searchAnalytics(req);
          // 150 query × page rows a day, more clicks first.
          const rows = daysOf(req.startDate, req.endDate).flatMap((d) =>
            Array.from({ length: 150 }, (_, i) => ({
              keys: [d, `q${i}`, `https://acme.com/p${i}`],
              clicks: 150 - i,
              impressions: 300,
              ctr: 0.5,
              position: 2,
            })),
          );
          const from = req.startRow ?? 0;
          return rows.slice(from, from + req.rowLimit);
        };
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '0', GSC_ROWS_PER_DAY: '100' }, [
          { id: 'acme', domain: 'acme.com', gscProperty: 'sc-domain:acme.com' },
        ]);
        const first = await sync(store, { config: cfg, clients: c, trigger: 'cron', now: NOW });
        // 4 days × 150 rows is more than 4 × 100: nothing written, split for the next run.
        expect(first.details!.find((d) => d.task === 'gsc.search_analytics')).toMatchObject({ status: 'skipped', rowsWritten: 0 });
        expect(await store.getMeta('gsc:chunk:acme')).toBe('1');
        expect(await store.latestDate('acme', 'gsc')).toBeNull();
        await sync(store, { config: cfg, clients: c, trigger: 'cron', now: NOW });
        const perDay = await store.queryPerformance({
          siteId: 'acme',
          source: 'gsc',
          range: { start: '2026-10-16', end: '2026-10-19' },
          dimensions: ['date', 'query'],
          limit: 1000,
        });
        expect(perDay).toHaveLength(400);
        // The 100 most clicked of each day.
        expect(Math.min(...perDay.map((r) => r.clicks))).toBe(51);
      });

      it("reads Web Analytics from the site's own Cloudflare account", async () => {
        const c = clients();
        const accounts: string[] = [];
        const rum = c.cloudflare!.webAnalytics.bind(c.cloudflare);
        c.cloudflare!.webAnalytics = async (account, tag, range) => {
          accounts.push(`${account}/${tag}`);
          return rum(account, tag, range);
        };
        const other = 'abcdef0123456789abcdef0123456789';
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '0' }, [
          { id: 'acme', domain: 'acme.com', webAnalyticsSiteTag: 'tag1' },
          { id: 'beta', domain: 'beta.dev', webAnalyticsSiteTag: 'tag2', cloudflareAccountId: other },
        ]);
        await sync(store, { config: cfg, clients: c, trigger: 'manual', now: NOW, timeBudgetMs: 60_000 });
        expect(new Set(accounts)).toEqual(new Set(['acct/tag1', `${other}/tag2`]));
        expect((await store.coverage('beta')).find((x) => x.dataset === 'web_analytics')?.lastDate).toBe('2026-10-19');
      });

      describe('when the Web Analytics account or tag of a site changes', () => {
        const OTHER = 'abcdef0123456789abcdef0123456789';
        const NEXT_DAY = new Date(NOW.getTime() + 86_400_000);
        const siteWith = (extra: object) =>
          config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '0' }, [
            { id: 'acme', domain: 'acme.com', webAnalyticsSiteTag: 'tag1', ...extra },
          ]);
        /** Only the sources in `known` have rows; the others answer with none, without an error. */
        const rumClients = (known: string[]) => {
          const c = clients();
          const ranges: string[] = [];
          const rum = c.cloudflare!.webAnalytics.bind(c.cloudflare);
          const vitals = c.cloudflare!.webVitals.bind(c.cloudflare);
          c.cloudflare!.webAnalytics = async (account, tag, range) => {
            ranges.push(`${range.start}..${range.end}`);
            return known.includes(`${account}/${tag}`) ? rum(account, tag, range) : { complete: true, rows: [] };
          };
          c.cloudflare!.webVitals = async (account, tag, range) =>
            known.includes(`${account}/${tag}`) ? vitals(account, tag, range) : { complete: true, rows: [] };
          return { c, ranges };
        };
        const run = (cfg: SearchkeepConfig, c: SourceClients, now = NOW) =>
          sync(store, { config: cfg, clients: c, trigger: 'cron', now, timeBudgetMs: 60_000 });
        const rumDays = async () => (await store.coverage('acme')).find((x) => x.dataset === 'web_analytics');
        const WINDOW = ['2026-10-19..2026-10-19', '2026-07-22..2026-10-18'];

        it.each([
          ['account', { cloudflareAccountId: OTHER }, `${OTHER}/tag1`],
          ['tag', { webAnalyticsSiteTag: 'tag9' }, 'acct/tag9'],
        ])('pulls the window again after the %s is corrected and nothing was stored', async (_what, corrected, source) => {
          const { c, ranges } = rumClients([source]);
          await run(siteWith({}), c);
          expect(ranges.splice(0)).toEqual(WINDOW);
          expect(await rumDays()).toMatchObject({ firstDate: null });

          await run(siteWith(corrected), c);
          expect(ranges.splice(0)).toEqual(WINDOW);
          expect(await rumDays()).toMatchObject({ firstDate: '2026-07-22', lastDate: '2026-10-19' });

          await run(siteWith(corrected), c);
          expect(ranges).toEqual([]);
        });

        it('pulls a site synced empty before the source was recorded once more, and only once', async () => {
          const { c, ranges } = rumClients([]);
          await store.setMeta(syncKeys.cfRum('acme'), '2026-10-19');
          await store.setMeta(syncKeys.cfRumFrom('acme'), '2026-07-22');
          await store.setMeta(syncKeys.cfRumChunk('acme'), '1');
          await run(siteWith({}), c);
          expect(ranges.splice(0)).toEqual(WINDOW);
          await run(siteWith({}), c);
          expect(ranges.splice(0)).toEqual([]);
          await run(siteWith({}), c, NEXT_DAY);
          expect(ranges).toEqual(['2026-10-20..2026-10-20']);
        });

        it('keeps stored data and its cursors', async () => {
          const { c, ranges } = rumClients(['acct/tag1', `${OTHER}/tag1`]);
          await run(siteWith({}), c);
          ranges.splice(0);
          await run(siteWith({ cloudflareAccountId: OTHER }), c);
          expect(ranges).toEqual([]);
          await run(siteWith({ cloudflareAccountId: OTHER }), c, NEXT_DAY);
          expect(ranges).toEqual(['2026-10-20..2026-10-20']);
          expect(await rumDays()).toMatchObject({ firstDate: '2026-07-22', lastDate: '2026-10-20' });
        });

        it('keeps the cursors of a site that has only Web Vitals', async () => {
          const { c, ranges } = rumClients([]);
          await store.setMeta(syncKeys.cfRum('acme'), '2026-10-19');
          await store.setMeta(syncKeys.cfRumFrom('acme'), '2026-07-22');
          await store.writeWebVitals('acme', [{ date: '2026-10-01', path: '/', lcpP75: 1800, inpP75: 100, clsP75: 0.01, samples: 5 }]);
          await run(siteWith({}), c);
          expect(ranges).toEqual([]);
        });
      });

      it('retries a Cloudflare range the API refuses as shorter ranges', async () => {
        const c = clients();
        const crawl = c.cloudflare!.crawlerRequests.bind(c.cloudflare);
        c.cloudflare!.crawlerRequests = async (zone, range, patterns) => {
          if (daysOf(range.start, range.end).length > 7)
            throw new SourceError('cloudflare', 200, 'GraphQL: cannot request a time range wider than 1w');
          return crawl(zone, range, patterns);
        };
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '0' }, [
          { id: 'acme', domain: 'acme.com', cloudflareZoneId: 'zone1' },
        ]);
        const first = await sync(store, { config: cfg, clients: c, trigger: 'cron', now: NOW });
        expect(first.details!.some((d) => d.status === 'error')).toBe(false);
        expect(await store.getMeta('cf:crawlers:chunk:acme')).toBe('9');
        await sync(store, { config: cfg, clients: c, trigger: 'cron', now: NOW });
        expect(await store.getMeta('cf:crawlers:chunk:acme')).toBe('3');
        await sync(store, { config: cfg, clients: c, trigger: 'cron', now: NOW });
        expect(await store.getMeta('cf:crawlers:from:acme')).toBe('2026-09-20');
        expect((await store.coverage('acme')).find((x) => x.dataset === 'ai_crawlers')).toMatchObject({
          firstDate: '2026-09-20',
          lastDate: '2026-10-19',
        });
        expect(await store.getMeta(syncKeys.backoff)).toBeNull();
      });

      it('keeps the range length after a network or server error, and splits only a range that keeps failing', async () => {
        const c = clients();
        const crawl = c.cloudflare!.crawlerRequests.bind(c.cloudflare);
        let failures = 1;
        c.cloudflare!.crawlerRequests = async (zone, range, patterns) => {
          if (failures > 0 && daysOf(range.start, range.end).length > 1) {
            failures--;
            throw new SourceError('cloudflare', 503, 'HTTP 503');
          }
          return crawl(zone, range, patterns);
        };
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '0' }, [
          { id: 'acme', domain: 'acme.com', cloudflareZoneId: 'zone1' },
        ]);
        const first = await sync(store, { config: cfg, clients: c, trigger: 'manual', now: NOW });
        expect(first.details!.some((d) => d.status === 'error')).toBe(true);
        expect(await store.getMeta('cf:crawlers:chunk:acme')).toBeNull();
        await sync(store, { config: cfg, clients: c, trigger: 'manual', now: NOW });
        expect(await store.getMeta('cf:crawlers:chunk:acme')).toBeNull();
        expect((await store.coverage('acme')).find((x) => x.dataset === 'ai_crawlers')).toMatchObject({ firstDate: '2026-09-20' });

        // A range that fails the same way on every attempt is split after the second failure.
        failures = Infinity;
        await store.deleteMeta('cf:crawlers:from:acme');
        await store.deleteMeta('cf:crawlers:acme');
        await sync(store, { config: cfg, clients: c, trigger: 'manual', now: NOW });
        await sync(store, { config: cfg, clients: c, trigger: 'manual', now: NOW });
        expect(await store.getMeta('cf:crawlers:chunk:acme')).toBeNull();
        await sync(store, { config: cfg, clients: c, trigger: 'manual', now: NOW });
        expect(Number(await store.getMeta('cf:crawlers:chunk:acme'))).toBeLessThan(30);
      });

      it('splits a range that needs more calls than one run allows, so it can finish', async () => {
        const c = clients();
        const searchAnalytics = c.gsc!.searchAnalytics.bind(c.gsc);
        c.gsc!.searchAnalytics = async (req) => {
          if (!req.dimensions.includes('query')) return searchAnalytics(req);
          // 90 rows a day: 360 rows for the 4 latest days, 4 pages of 100, so 6 calls in all.
          const rows = daysOf(req.startDate, req.endDate).flatMap((d) =>
            Array.from({ length: 90 }, (_, i) => ({
              keys: [d, `q${i}`, `https://acme.com/p${i}`],
              clicks: 1,
              impressions: 10,
              ctr: 0.1,
              position: 4,
            })),
          );
          const from = req.startRow ?? 0;
          return rows.slice(from, from + req.rowLimit);
        };
        // 5 calls per run (the smallest budget) never fit the 6 the 4-day range needs.
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '5', GSC_BACKFILL_MONTHS: '0', GSC_ROWS_PER_DAY: '100' }, [
          { id: 'acme', domain: 'acme.com', gscProperty: 'sc-domain:acme.com' },
        ]);
        const first = await sync(store, { config: cfg, clients: c, trigger: 'cron', now: NOW });
        expect(first.message).toMatch(/API call budget reached/);
        expect(await store.latestDate('acme', 'gsc')).toBeNull();
        expect(await store.getMeta('gsc:chunk:acme')).toBe('1');
        // One day (3 calls) per run from here on.
        for (let i = 0; i < 6; i++) await sync(store, { config: cfg, clients: c, trigger: 'cron', now: NOW });
        const rows = await store.queryPerformance({
          siteId: 'acme',
          source: 'gsc',
          range: { start: '2026-10-16', end: '2026-10-19' },
          dimensions: ['date', 'query'],
          limit: 1000,
        });
        expect(rows).toHaveLength(360);
      });

      it('stops for this run when the database is busy, without failing a task, and continues next run', async () => {
        class Busy extends Error {}
        let fail = true;
        // The store as it is, except that the first search write finds the database busy.
        const busyStore = new Proxy(store, {
          get(target, prop) {
            if (prop === 'isBusy') return (e: unknown) => e instanceof Busy;
            if (prop === 'writeSearchFacts')
              return async (...args: Parameters<Store['writeSearchFacts']>) => {
                if (fail) {
                  fail = false;
                  throw new Busy('busy');
                }
                return target.writeSearchFacts(...args);
              };
            const v = Reflect.get(target, prop, target) as unknown;
            return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
          },
        }) as Store;
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '0' }, [searchOnly(SITE)]);
        const first = await sync(busyStore, { config: cfg, clients: clients(), trigger: 'cron', now: NOW });
        expect(first.status).toBe('partial');
        expect(first.message).toMatch(/database busy/);
        expect(first.details!.some((d) => d.status === 'error')).toBe(false);
        expect(await store.getMeta(syncKeys.backoff)).toBeNull();
        await sync(busyStore, { config: cfg, clients: clients(), trigger: 'cron', now: NOW });
        expect(await store.latestDate('acme', 'gsc')).toBe('2026-10-19');
      });

      it('stops gracefully when the busy database also refuses the writes that follow', async () => {
        class Busy extends Error {}
        // From the first search write on, every write fails for a while, as an overloaded D1 does.
        let busyWrites = 0;
        const failing = new Set(['writeSearchFacts', 'deleteMeta', 'setMeta']);
        const busyStore = new Proxy(store, {
          get(target, prop) {
            if (prop === 'isBusy') return (e: unknown) => e instanceof Busy;
            const v = Reflect.get(target, prop, target) as unknown;
            if (typeof v !== 'function') return v;
            const fn = (v as (...a: unknown[]) => Promise<unknown>).bind(target);
            if (!failing.has(String(prop))) return fn;
            return async (...args: unknown[]) => {
              if (prop === 'writeSearchFacts' && busyWrites === 0) busyWrites = 1;
              if (busyWrites > 0 && busyWrites <= 3) {
                busyWrites++;
                throw new Busy('busy');
              }
              return fn(...args);
            };
          },
        }) as Store;
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '0' }, [searchOnly(SITE)]);
        const run = await sync(busyStore, { config: cfg, clients: clients(), trigger: 'cron', now: NOW });
        expect(run.status).toBe('partial');
        expect(run.message).toMatch(/database busy/);
        expect(run.details!.some((d) => d.status === 'error')).toBe(false);
      });

      it('finishes the run when brand flags cannot be written, and classifies them next run', async () => {
        // D1 answers a query that needs too much CPU with "exceeded its CPU time limit and was reset".
        let fail = true;
        const failingStore = new Proxy(store, {
          get(target, prop) {
            if (prop === 'setBrandFlags')
              return async (...args: Parameters<Store['setBrandFlags']>) => {
                if (fail) {
                  fail = false;
                  throw new Error('D1_ERROR: D1 DB exceeded its CPU time limit and was reset.');
                }
                return target.setBrandFlags(...args);
              };
            const v = Reflect.get(target, prop, target) as unknown;
            return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
          },
        }) as Store;
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '0' }, [searchOnly(SITE)]);
        const first = await sync(failingStore, { config: cfg, clients: clients(), trigger: 'cron', now: NOW });
        expect(first.status).toBe('partial');
        expect(first.message).toMatch(/Brand flags could not be updated/);
        expect(first.details!.some((d) => d.status === 'error')).toBe(false);
        expect(await store.latestDate('acme', 'gsc')).toBe('2026-10-19');
        expect((await store.listQueriesForBrandClassification('acme', 'acme', 10)).length).toBeGreaterThan(0);
        await sync(failingStore, { config: cfg, clients: clients(), trigger: 'cron', now: NOW });
        expect(await store.listQueriesForBrandClassification('acme', 'acme', 10)).toHaveLength(0);
      });

      it('marks a run left as running as interrupted', async () => {
        const stale = await store.startSyncRun({
          startedAt: '2026-10-20T03:00:00.000Z',
          trigger: 'cron',
          status: 'running',
          rowsWritten: 0,
        });
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '0' }, [searchOnly(SITE)]);
        await sync(store, { config: cfg, clients: clients(), trigger: 'cron', now: NOW });
        const run = (await store.listSyncRuns(10)).find((r) => r.id === stale)!;
        expect(run.status).toBe('error');
        expect(run.message).toMatch(/Did not finish/);
      });

      it('stops history for the run once it wrote enough rows', async () => {
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '1' }, [searchOnly(SITE)]);
        const first = await sync(store, { config: cfg, clients: clients(), trigger: 'cron', now: NOW, maxRowsPerRun: 1 });
        expect(first.message).toMatch(/enough rows for one run/);
        // The latest days are in; history waits for the next run.
        expect(await store.latestDate('acme', 'gsc')).toBe('2026-10-19');
        expect(await store.getMeta('gsc:backfill:acme')).toBe('2026-10-16');
        await sync(store, { config: cfg, clients: clients(), trigger: 'cron', now: NOW });
        expect(await store.getMeta('gsc:backfill:acme')).toBe('2026-09-20');
      });

      it('classifies brand queries a few at a time when asked to', async () => {
        const cfg = config();
        await store.writeSearchFacts(
          'acme',
          'gsc',
          ['acme', 'acme login', 'widgets'].map((query) => ({
            date: '2026-10-01',
            kind: 'query_page' as const,
            query,
            page: '/',
            clicks: 1,
            impressions: 1,
          })),
        );
        expect(await classifyBrandQueries(store, cfg, SITE, 2)).toBe(2);
        expect(await classifyBrandQueries(store, cfg, SITE, 2)).toBe(1);
        expect(await classifyBrandQueries(store, cfg, SITE, 2)).toBe(0);
      });

      it('retries a failing task later, or right away on Sync now', async () => {
        const c = clients();
        let sitemapCalls = 0;
        c.gsc!.listSitemaps = async () => {
          sitemapCalls++;
          throw new SourceError('gsc', 403, 'HTTP 403: forbidden');
        };
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '0' }, [searchOnly(SITE)]);
        const first = await sync(store, { config: cfg, clients: c, trigger: 'cron', now: NOW });
        expect(first.status).toBe('partial');
        expect(sitemapCalls).toBe(1);
        const at = new Date('2026-10-20T04:05:00Z');
        const next = await sync(store, { config: cfg, clients: c, trigger: 'cron', now: at });
        expect(sitemapCalls).toBe(1);
        expect(next.message).toMatch(/1 failed task waits to be retried/);
        const report = await syncProgress({ store, config: cfg, clients: c, now: () => at });
        expect(report.summary.issues).toBe(1);
        expect(report.sites[0]!.datasets.find((d) => d.dataset === 'gsc')).toMatchObject({
          state: 'error',
          message: 'gsc: HTTP 403: forbidden',
        });
        await sync(store, { config: cfg, clients: c, trigger: 'manual', now: new Date('2026-10-20T04:06:00Z') });
        expect(sitemapCalls).toBe(2);
        // The cron waits out the longer backoff after the second failure (20 minutes).
        await sync(store, { config: cfg, clients: c, trigger: 'cron', now: new Date('2026-10-20T04:20:00Z') });
        expect(sitemapCalls).toBe(2);
        await sync(store, { config: cfg, clients: clients(), trigger: 'cron', now: new Date('2026-10-20T04:30:00Z') });
        expect(await store.getMeta(syncKeys.backoff)).toBeNull();
      });

      it('syncs other search types, search appearance, the branded split and opt-in segments, each with its own cursors', async () => {
        const cfg = config(
          {
            SYNC_MAX_CALLS_PER_RUN: '900',
            GSC_BACKFILL_MONTHS: '1',
            GSC_SEARCH_TYPES: 'image,video,discover,webMultimodal',
            GSC_SEARCH_APPEARANCE: 'true',
            GSC_BRANDED: 'true',
            GSC_SEGMENT_SITES: 'acme',
          },
          [searchOnly(SITE), searchOnly(SITE_2)],
        );
        const c = clients();
        const calls: string[] = [];
        const searchAnalytics = c.gsc!.searchAnalytics.bind(c.gsc);
        c.gsc!.searchAnalytics = async (req) => {
          calls.push(`${req.type ?? 'web'}:${req.dimensions.join('+')}${req.searchAppearance ? `=${req.searchAppearance}` : ''}`);
          return searchAnalytics(req);
        };
        const run = await sync(store, { config: cfg, clients: c, trigger: 'manual', now: NOW, timeBudgetMs: 60_000 });
        expect(run.status).toBe('ok');
        const ctx = { store, config: cfg };
        const range = { start: '2026-10-01', end: '2026-10-19' };
        // Image search is kept apart from web search.
        expect((await queryPerformance(ctx, { site: 'acme', ...range })).rows[0]).toMatchObject({ clicks: 190 });
        const image = await queryPerformance(ctx, { site: 'acme', ...range, searchType: 'image', dimensions: ['query'] });
        expect(image).toMatchObject({ searchType: 'image', rows: [{ query: 'acme widgets', clicks: 171, position: 3 }] });
        // Discover: pages only, without positions; queries are refused.
        const discover = await queryPerformance(ctx, { site: 'acme', ...range, searchType: 'discover', dimensions: ['page'] });
        expect(discover.rows).toEqual([{ page: '/widgets', clicks: 57, impressions: 570, ctr: 0.1, position: null }]);
        await expect(queryPerformance(ctx, { site: 'acme', ...range, searchType: 'discover', dimensions: ['query'] })).rejects.toThrow(
          /pages, not queries/,
        );
        await expect(findQuickWins(ctx, { site: 'acme', ...range, searchType: 'discover' })).rejects.toThrow(/pages only/);
        // Multimodal search (Lens, Circle to Search) is requested by date and page only, never by query.
        expect(new Set(calls.filter((x) => x.startsWith('webMultimodal:')))).toEqual(
          new Set(['webMultimodal:date', 'webMultimodal:date+page']),
        );
        const multimodal = await queryPerformance(ctx, { site: 'acme', ...range, searchType: 'webMultimodal', dimensions: ['page'] });
        expect(multimodal.rows).toEqual([{ page: '/widgets', clicks: 57, impressions: 570, ctr: 0.1, position: null }]);
        await expect(findQuickWins(ctx, { site: 'acme', ...range, searchType: 'webMultimodal' })).rejects.toThrow(/pages only/);
        // Video search had no data: one call per range, nothing stored.
        expect((await queryPerformance(ctx, { site: 'acme', ...range, searchType: 'video' })).rows).toEqual([]);
        // News is not synced.
        expect(calls.some((x) => x.startsWith('news:') || x.startsWith('googleNews:'))).toBe(false);
        expect((await queryPerformance(ctx, { site: 'acme', ...range, searchType: 'news' })).notes).toContain(
          'The news search type is not synced (GSC_SEARCH_TYPES), so there is no data for it.',
        );
        // Search appearance takes two steps: the appearances of a range, then one series each.
        expect(calls.filter((x) => x === 'web:searchAppearance')).toHaveLength(4);
        expect(calls.filter((x) => x === 'web:date=VIDEO')).toHaveLength(4);
        const appearance = await queryPerformance(ctx, { site: 'acme', ...range, dimensions: ['appearance'] });
        expect(appearance.rows.map((r) => [r.appearance, r.clicks])).toEqual([
          ['VIDEO', 38],
          ['REVIEW_SNIPPET', 19],
        ]);
        await expect(queryPerformance(ctx, { site: 'acme', ...range, dimensions: ['appearance', 'page'] })).rejects.toThrow(/on its own/);
        // Google's branded split: one call per range, by date and brandedClassification.
        expect(calls.filter((x) => x === 'web:date+brandedClassification')).toHaveLength(4);
        const branded = await queryPerformance(ctx, { site: 'acme', ...range, dimensions: ['branded'] });
        expect(branded.rows).toEqual([
          { branded: 'NON_BRANDED', clicks: 133, impressions: 1330, ctr: 0.1, position: 6 },
          { branded: 'BRANDED', clicks: 57, impressions: 570, ctr: 0.1, position: 2 },
        ]);
        expect(branded.notes.join(' ')).toMatch(/Google's own classification/);
        const brandedSeries = await queryPerformance(ctx, { site: 'acme', ...range, dimensions: ['week'], branded: 'branded' });
        expect(brandedSeries.rows.map((r) => r.clicks)).toEqual([12, 21, 21, 3]);
        await expect(queryPerformance(ctx, { site: 'acme', ...range, dimensions: ['branded', 'query'] })).rejects.toThrow(/site totals/);
        await expect(queryPerformance(ctx, { site: 'acme', ...range, dimensions: ['branded'], brand: 'brand' })).rejects.toThrow(
          /brand regex/,
        );
        await expect(queryPerformance(ctx, { site: 'acme', ...range, branded: 'maybe' })).rejects.toThrow(/BRANDED, NON_BRANDED/);
        await expect(queryPerformance(ctx, { site: 'acme', ...range, dimensions: ['branded'], searchType: 'image' })).rejects.toThrow(
          /web search only/,
        );
        // Country and device of queries and pages, for the opted-in site only.
        const usa = await queryPerformance(ctx, { site: 'acme', ...range, dimensions: ['query'], country: 'usa' });
        expect(usa.rows).toEqual([expect.objectContaining({ query: 'acme widgets', clicks: 76 })]);
        const mobile = await queryPerformance(ctx, { site: 'acme', ...range, dimensions: ['page', 'device'] });
        expect(mobile.rows).toEqual([expect.objectContaining({ page: '/widgets', device: 'MOBILE', clicks: 76 })]);
        await expect(queryPerformance(ctx, { site: 'beta', ...range, dimensions: ['query'], country: 'usa' })).rejects.toThrow(
          /GSC_SEGMENT_SITES/,
        );
        // Each dataset backfills on its own cursor (segments are capped at 3 months; 1 here).
        const cursors = await store.listMeta('gsc:');
        for (const d of ['image', 'video', 'discover', 'webMultimodal', 'appearance', 'branded', 'segments']) {
          expect(cursors[`gsc:${d}:backfill:acme`]).toBe('2026-09-20');
        }
        expect(cursors['gsc:backfill:acme']).toBe('2026-09-20');
        expect(cursors['gsc:segments:backfill:beta']).toBeUndefined();
        // A second run the same day has nothing due.
        expect((await sync(store, { config: cfg, clients: c, trigger: 'cron', now: NOW })).status).toBe('skipped');
      });

      it("asks for Google's branded split only from the day Search Console has it", async () => {
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '12', GSC_BRANDED: 'true' }, [
          { id: 'acme', domain: 'acme.com', gscProperty: 'sc-domain:acme.com' },
        ]);
        const c = clients();
        const ranges: string[] = [];
        const searchAnalytics = c.gsc!.searchAnalytics.bind(c.gsc);
        c.gsc!.searchAnalytics = async (req) => {
          if (req.dimensions.includes('brandedClassification')) ranges.push(`${req.startDate}..${req.endDate}`);
          return searchAnalytics(req);
        };
        expect((await sync(store, { config: cfg, clients: c, trigger: 'manual', now: NOW, timeBudgetMs: 60_000 })).status).toBe('ok');
        expect(ranges.length).toBeGreaterThan(1);
        expect(ranges.every((r) => r >= GSC_BRANDED_SINCE)).toBe(true);
        expect(ranges.some((r) => r.startsWith(`${GSC_BRANDED_SINCE}..`))).toBe(true);
        // Older ranges are passed over without a call, and the backfill still completes.
        expect(await store.getMeta('gsc:branded:backfill:acme')).toBe('2025-10-20');
        const rows = await store.queryPerformance({
          siteId: 'acme',
          source: 'gsc',
          range: { start: '2025-10-20', end: '2026-10-19' },
          dimensions: ['month'],
          filters: { branded: 'BRANDED' },
          orderBy: 'date',
          order: 'asc',
        });
        expect(rows[0]).toMatchObject({ month: '2026-02', clicks: 24 });
      });

      it("syncs Google's generative AI data apart from all traffic, from the day Search Console has it", async () => {
        const cfg = config(
          { SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '12', GSC_GENERATIVE_AI: 'true', GSC_SEARCH_TYPES: 'discover,image' },
          [{ id: 'acme', domain: 'acme.com', gscProperty: 'sc-domain:acme.com' }],
        );
        const c = clients();
        const ai: string[] = [];
        const searchAnalytics = c.gsc!.searchAnalytics.bind(c.gsc);
        c.gsc!.searchAnalytics = async (req) => {
          if (req.scope) {
            expect(req.dimensions).not.toContain('query');
            ai.push(`${req.type}:${req.dimensions.join('+')}:${req.startDate}..${req.endDate}`);
          }
          return searchAnalytics(req);
        };
        expect((await sync(store, { config: cfg, clients: c, trigger: 'manual', now: NOW, timeBudgetMs: 60_000 })).status).toBe('ok');
        // Web search and Discover (synced, and covered by the scope); never image search.
        expect(new Set(ai.map((x) => x.split(':')[0]))).toEqual(new Set(['web', 'discover']));
        expect(ai.every((x) => x.split(':')[2]! >= GSC_GENERATIVE_AI_SINCE)).toBe(true);
        expect(ai.some((x) => x.includes(`:${GSC_GENERATIVE_AI_SINCE}..`))).toBe(true);
        // Older ranges are passed over without a call, and both backfills complete.
        expect(await store.getMeta('gsc:ai:backfill:acme')).toBe('2025-10-20');
        expect(await store.getMeta('gsc:ai_discover:backfill:acme')).toBe('2025-10-20');
        const ctx = { store, config: cfg };
        const range = { start: '2026-10-01', end: '2026-10-19' };
        // Stored apart: web search totals are unchanged.
        expect((await queryPerformance(ctx, { site: 'acme', ...range })).rows[0]).toMatchObject({ clicks: 190 });
        const totals = await queryPerformance(ctx, { site: 'acme', ...range, scope: 'generativeAi' });
        expect(totals).toMatchObject({ scope: 'generativeAi', rows: [{ clicks: 38, impressions: 760, position: null }] });
        expect(totals.notes.join(' ')).toMatch(/no queries and no positions/);
        const pages = await queryPerformance(ctx, { site: 'acme', ...range, scope: 'generativeai', dimensions: ['page'] });
        expect(pages.rows).toEqual([{ page: '/widgets', clicks: 19, impressions: 380, ctr: 0.05, position: null }]);
        const discover = await queryPerformance(ctx, { site: 'acme', ...range, searchType: 'discover', scope: 'generativeAi' });
        expect(discover.rows[0]).toMatchObject({ clicks: 38 });
        // Earlier than Search Console has it: a note.
        const early = await queryPerformance(ctx, { site: 'acme', start: '2026-05-01', end: '2026-05-31', scope: 'generativeAi' });
        expect(early.notes.join(' ')).toMatch(/no generative AI data before 2026-05-18/);
        for (const bad of [
          { dimensions: ['query'] as PerformanceDimension[] },
          { dimensions: ['country'] as PerformanceDimension[] },
          { brand: 'brand' as const },
          { searchType: 'image' as const },
          { source: 'bing' as const },
          { scope: 'aiMode' },
        ]) {
          await expect(queryPerformance(ctx, { site: 'acme', ...range, scope: 'generativeAi', ...bad })).rejects.toThrow(
            /scope|generative AI/,
          );
        }
      });

      it('recovers the days another dataset missed while web search kept syncing', async () => {
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '0', GSC_SEARCH_TYPES: 'image' }, [
          { id: 'acme', domain: 'acme.com', gscProperty: 'sc-domain:acme.com' },
        ]);
        const c = clients();
        let imageDown = false;
        const searchAnalytics = c.gsc!.searchAnalytics.bind(c.gsc);
        c.gsc!.searchAnalytics = async (req) => {
          if (req.type === 'image' && imageDown) throw new SourceError('gsc', 500, 'HTTP 500: backend error');
          return searchAnalytics(req);
        };
        const at = (d: string) => new Date(`${d}T04:00:00Z`);
        await sync(store, { config: cfg, clients: c, trigger: 'manual', now: at('2026-10-20') });
        // Image search fails for six days; web search keeps its latest days.
        imageDown = true;
        for (const d of daysOf('2026-10-21', '2026-10-26')) await sync(store, { config: cfg, clients: c, trigger: 'manual', now: at(d) });
        expect(await store.latestDate('acme', 'gsc')).toBe('2026-10-25');
        imageDown = false;
        await sync(store, { config: cfg, clients: c, trigger: 'manual', now: at('2026-10-27') });
        const image = await store.queryPerformance({
          siteId: 'acme',
          source: 'gsc',
          searchType: 'image',
          range: { start: '2026-10-01', end: '2026-10-31' },
          dimensions: ['date'],
          orderBy: 'date',
          order: 'asc',
        });
        expect(image.map((r) => r.date)).toEqual(daysOf('2026-10-16', '2026-10-26'));
      });

      describe('index coverage', () => {
        const SITEMAPS: Record<string, SitemapContents> = {
          'https://acme.com/sitemap.xml': {
            urls: [],
            sitemaps: ['https://acme.com/s1.xml', 'https://acme.com/s2.xml', 'https://elsewhere.example/s3.xml'],
          },
          'https://acme.com/s1.xml': { urls: ['https://acme.com/', 'https://acme.com/a', 'https://www.acme.com/b'], sitemaps: [] },
          'https://acme.com/s2.xml': { urls: ['https://acme.com/c', 'https://other.example/x', 'https://acme.com/d'], sitemaps: [] },
        };
        const setup = () => {
          const files = structuredClone(SITEMAPS);
          const read: string[] = [];
          const inspected: string[] = [];
          const c: SourceClients = {
            ...clients(),
            sitemaps: {
              async read(url) {
                read.push(url);
                const f = files[url];
                if (!f) throw new SourceError('sitemap', 404, 'HTTP 404');
                return f;
              },
            },
          };
          c.gsc!.inspectUrl = async (_property, url) => {
            inspected.push(url);
            if (url.endsWith('/d')) throw new SourceError('gsc', 400, 'HTTP 400: URL is not in the property');
            const excluded = url.endsWith('/a');
            return {
              url,
              verdict: excluded ? 'NEUTRAL' : 'PASS',
              coverageState: excluded ? 'Crawled - currently not indexed' : 'Submitted and indexed',
              indexingState: 'INDEXING_ALLOWED',
              robotsTxtState: 'ALLOWED',
              pageFetchState: 'SUCCESSFUL',
              lastCrawlTime: '2026-10-10T08:00:00Z',
              googleCanonical: excluded ? null : url,
              userCanonical: null,
              crawledAs: 'MOBILE',
              mobileUsabilityVerdict: null,
              richResultsVerdict: url.endsWith('/c') ? 'FAIL' : null,
              richResultTypes: url.endsWith('/c') ? ['Product snippets'] : [],
              richResultIssues: url.endsWith('/c')
                ? [{ type: 'Product snippets', severity: 'ERROR', message: 'Missing field "name"' }]
                : [],
              inspectionResultLink: null,
            };
          };
          return { c, files, read, inspected };
        };
        const gscOnly = [{ id: 'acme', domain: 'acme.com', gscProperty: 'sc-domain:acme.com' }];

        it('inspects sitemap URLs in the property, up to the daily allowance, and keeps the changes', async () => {
          const { c, files, read, inspected } = setup();
          const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '0', GSC_INSPECTIONS_PER_DAY: '3' }, gscOnly);
          const ops = (now: Date) => ({ store, config: cfg, clients: c, now: () => now });
          const run = await sync(store, { config: cfg, clients: c, trigger: 'cron', now: NOW });
          expect(run.status).toBe('ok');
          // Sitemaps on other hosts and URLs outside the property are left out.
          expect(read).toEqual(['https://acme.com/sitemap.xml', 'https://acme.com/s1.xml', 'https://acme.com/s2.xml']);
          expect(inspected).toEqual(['https://acme.com/', 'https://acme.com/a', 'https://acme.com/c']);
          let cov = await indexCoverage(ops(NOW), { site: 'acme' });
          expect(cov.totals).toMatchObject({ urls: 5, inspected: 3, indexed: 2, notIndexed: 1, pending: 2 });
          expect(cov.richResults.issues).toEqual([
            { type: 'Product snippets', severity: 'ERROR', message: 'Missing field "name"', urls: 1 },
          ]);
          expect(cov.urls[0]).toMatchObject({
            url: 'https://acme.com/a',
            verdict: 'NEUTRAL',
            coverageState: 'Crawled - currently not indexed',
          });

          // The allowance for the day is spent.
          expect((await sync(store, { config: cfg, clients: c, trigger: 'cron', now: NOW })).status).toBe('skipped');
          expect(inspected).toHaveLength(3);

          // The next day: the URLs not inspected yet. One Google refuses is recorded, not retried before the others.
          const next = new Date('2026-10-21T04:00:00Z');
          await sync(store, { config: cfg, clients: c, trigger: 'cron', now: next });
          expect(inspected.slice(3)).toEqual(['https://acme.com/d', 'https://www.acme.com/b']);
          cov = await indexCoverage(ops(next), { site: 'acme' });
          expect(cov.totals).toMatchObject({ urls: 5, inspected: 5, errors: 1, pending: 0 });
          expect((await indexCoverage(ops(next), { site: 'acme', verdict: 'ERROR' })).urls).toEqual([
            expect.objectContaining({ url: 'https://acme.com/d', error: expect.stringContaining('not in the property') }),
          ]);

          // A week later every URL is due again. /a is indexed now, /c left the sitemaps.
          files['https://acme.com/s2.xml']!.urls = ['https://acme.com/d'];
          const inspect = c.gsc!.inspectUrl.bind(c.gsc);
          c.gsc!.inspectUrl = async (property, url) => ({
            ...(await inspect(property, url)),
            verdict: 'PASS',
            coverageState: 'Submitted and indexed',
          });
          const week = new Date('2026-10-28T04:00:00Z');
          await sync(store, { config: cfg, clients: c, trigger: 'cron', now: week });
          cov = await indexCoverage(ops(week), { site: 'acme' });
          expect(cov.totals.urls).toBe(4);
          expect(cov.changes).toEqual([
            {
              url: 'https://acme.com/a',
              from: 'Crawled - currently not indexed',
              to: 'Submitted and indexed',
              changedAt: week.toISOString(),
            },
          ]);
        });

        it('stops for the day at the URL Inspection quota without pausing Search Console', async () => {
          const { c, inspected } = setup();
          c.gsc!.inspectUrl = async (_property, url) => {
            inspected.push(url);
            throw new SourceError('gsc', 429, 'HTTP 429: Quota exceeded', { rateLimited: true });
          };
          const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '0' }, gscOnly);
          const run = await sync(store, { config: cfg, clients: c, trigger: 'cron', now: NOW });
          expect(run.status).toBe('ok');
          expect(inspected).toHaveLength(1);
          expect(await store.getMeta(syncKeys.backoff)).toBeNull();
          await sync(store, { config: cfg, clients: c, trigger: 'cron', now: new Date('2026-10-20T05:00:00Z') });
          expect(inspected).toHaveLength(1);
        });

        it('only uses the calls left over and never makes a run partial', async () => {
          const { c, inspected } = setup();
          const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '5', GSC_BACKFILL_MONTHS: '0' }, gscOnly);
          const statuses: string[] = [];
          for (let i = 0; i < 4; i++) {
            const r = await sync(store, { config: cfg, clients: c, trigger: 'cron', now: NOW });
            statuses.push(r.message ? `${r.status}: ${r.message}` : r.status);
          }
          // Search Console first (4 calls), then index coverage with what is left, a few calls per run.
          expect(statuses).toEqual(['ok', 'ok', 'ok', 'skipped: Nothing due.']);
          expect(inspected).toHaveLength(5);
          expect(await store.latestDate('acme', 'gsc')).toBe('2026-10-19');
        });

        it('is off with GSC_INSPECTIONS_PER_DAY=0', async () => {
          const { c, read } = setup();
          const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '0', GSC_INSPECTIONS_PER_DAY: '0' }, gscOnly);
          await sync(store, { config: cfg, clients: c, trigger: 'cron', now: NOW });
          expect(read).toEqual([]);
          expect((await indexCoverage({ store, config: cfg, clients: c }, { site: 'acme' })).notes[0]).toMatch(/off/);
        });
      });

      it('reports sync progress from waiting to done', async () => {
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '10', GSC_BACKFILL_MONTHS: '1' }, [SITE, SITE_2]);
        const at = () => NOW;
        const before = await syncProgress({ store, config: cfg, clients: clients(), now: at });
        expect(before.phase).toBe('waiting');
        expect(before.summary).toEqual({ sites: 2, sitesWithRecentData: 0, apps: 0, appsWithRecentData: 0, historyPercent: 0, issues: 0 });
        expect(before.sites[0]!.datasets.map((d) => [d.dataset, d.state])).toEqual([
          ['gsc', 'waiting'],
          ['bing', 'waiting'],
          ['ai_crawlers', 'waiting'],
          ['search_crawlers', 'waiting'],
          ['web_analytics', 'waiting'],
        ]);

        await sync(store, { config: cfg, clients: clients(), trigger: 'cron', now: NOW });
        const during = await syncProgress({ store, config: cfg, clients: clients(), now: at });
        expect(during.phase).toBe('recent');
        expect(during.lastRun).toMatchObject({ status: 'partial' });

        // A larger run brings in the rest of the latest days and starts on history.
        const bigger = config({ SYNC_MAX_CALLS_PER_RUN: '20', GSC_BACKFILL_MONTHS: '1' }, [SITE, SITE_2]);
        await sync(store, { config: bigger, clients: clients(), trigger: 'cron', now: NOW });
        const history = await syncProgress({ store, config: cfg, clients: clients(), now: at });
        expect(history.phase).toBe('history');
        expect(history.summary.sitesWithRecentData).toBe(2);
        expect(history.summary.historyPercent).toBeGreaterThan(0);
        expect(history.summary.historyPercent).toBeLessThan(100);
        expect(history.sites[0]!.datasets.find((d) => d.dataset === 'gsc')).toMatchObject({
          state: 'syncing',
          recent: true,
          complete: false,
          target: '2026-09-20',
        });
      });

      it('keeps the forward-only Cloudflare cursors of older versions', async () => {
        // Older versions synced Cloudflare forward from the start of its window and kept no lookback cursor.
        await store.setMeta('cf:crawlers:acme', '2026-10-18');
        await store.setMeta('cf:rum:acme', '2026-10-18');
        const cfg = config({ SYNC_MAX_CALLS_PER_RUN: '900', GSC_BACKFILL_MONTHS: '0' });
        const days: string[] = [];
        const searchDays: string[] = [];
        const c = clients();
        const crawl = c.cloudflare!.crawlerRequests.bind(c.cloudflare);
        c.cloudflare!.crawlerRequests = async (zone, range, patterns) => {
          (patterns.includes('GPTBot') ? days : searchDays).push(`${range.start}..${range.end}`);
          return crawl(zone, range, patterns);
        };
        const before = await syncProgress({ store, config: cfg, clients: c, now: () => NOW });
        expect(before.sites[0]!.datasets.find((d) => d.dataset === 'ai_crawlers')).toMatchObject({
          recent: true,
          complete: true,
          percent: 100,
        });
        await sync(store, { config: cfg, clients: c, trigger: 'cron', now: NOW });
        expect(days).toEqual(['2026-10-19..2026-10-19']);
        expect(await store.getMeta('cf:crawlers:from:acme')).toBeNull();
        // Search engine crawlers are new to such a deployment: yesterday, then their own lookback.
        expect(searchDays).toEqual(['2026-10-19..2026-10-19', '2026-09-20..2026-10-18']);
      });

      it('reports setup status without secrets', async () => {
        const cfg = config({
          GSC_CLIENT_EMAIL: 'sa@x.iam.gserviceaccount.com',
          GSC_PRIVATE_KEY: 'pk-s3cr3t-value',
          BING_API_KEY: 'bing-s3cr3t',
          CLOUDFLARE_API_TOKEN: 'cf-s3cr3t',
        });
        const readiness = evaluateReadiness({
          configured: true,
          identityOk: true,
          inspection: { appFound: true, managedOAuthEnabled: true, broadPolicyReasons: [] },
        });
        const status = await setupStatus({ store, config: cfg, clients: clients() }, { readiness });
        const text = JSON.stringify(status);
        expect(text).not.toContain('pk-s3cr3t-value');
        expect(text).not.toContain('bing-s3cr3t');
        expect(text).not.toContain('cf-s3cr3t');
        expect(status.state).toBe('ready');
        expect(status.checks.find((c) => c.id === 'probe.gsc')!.status).toBe('ok');
        expect(status.checks.find((c) => c.id === 'sync.progress')).toMatchObject({ status: 'ok' });
        expect(status.syncProgress.phase).toBe('waiting');
        const sites = await listSites({ store, config: cfg, clients: clients() });
        expect(sites.sites[0]!.sources).toEqual({
          gsc: true,
          bing: true,
          aiCrawlers: true,
          searchCrawlers: true,
          webAnalytics: true,
          indexCoverage: false,
          segments: false,
        });
      });

      it('runs the source probes at the same time and lists their checks in order', async () => {
        const cfg = config({
          GSC_CLIENT_EMAIL: 'sa@x.iam.gserviceaccount.com',
          GSC_PRIVATE_KEY: 'pk',
          BING_API_KEY: 'b',
          CLOUDFLARE_API_TOKEN: 'c',
        });
        const readiness = evaluateReadiness({
          configured: true,
          identityOk: true,
          inspection: { appFound: true, managedOAuthEnabled: true, broadPolicyReasons: [] },
        });
        // Each probe waits until all three have started: run one after another, they would never finish.
        let started = 0;
        let release!: () => void;
        const allStarted = new Promise<void>((r) => (release = r));
        const gate = async () => {
          if (++started === 3) release();
          await allStarted;
        };
        const base = clients();
        const c: SourceClients = {
          ...base,
          cloudflare: {
            ...base.cloudflare!,
            async verifyToken() {
              await gate();
              return { active: true };
            },
          },
          gsc: {
            ...base.gsc!,
            async listProperties() {
              await gate();
              throw new Error('GSC is down');
            },
          },
          bing: {
            ...base.bing!,
            async getUserSites() {
              await gate();
              return base.bing!.getUserSites();
            },
          },
        };
        const status = await setupStatus({ store, config: cfg, clients: c }, { readiness });
        const probes = status.checks.filter((x) => x.id.startsWith('probe.'));
        expect(probes.map((x) => [x.id, x.status])).toEqual([
          ['probe.cloudflare_token', 'ok'],
          ['probe.gsc', 'error'],
          ['probe.bing', 'ok'],
        ]);
        expect(probes[1]!.detail).toContain('GSC is down');
      });
    });
  });
}
