/**
 * Store contract tests for long ranges and long lists: a time series has its newest days, a total
 * counts the rows a limit cut, and a note says when something was cut.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { aiCrawlers, aiReferrals } from '../analysis/geo.js';
import { overview } from '../analysis/ops.js';
import { queryPerformance } from '../analysis/search.js';
import { siteTraffic } from '../analysis/traffic.js';
import { appFrameworkReport, appPerformance, appRevenue, appReviews, appStability, appSubscriptions } from '../apps/analysis.js';
import { loadConfig, type SearchkeepConfig } from '../config.js';
import { addDays, eachDay } from '../dates.js';
import type { SourceClients } from '../sources.js';
import type { Store } from '../store.js';
import type { AppFrameworkInput, AppProductInput, AppStoreDailyInput, CrawlerRequestInput } from '../types.js';

const SITE = { id: 'acme', domain: 'acme.com', cloudflareZoneId: 'zone1', webAnalyticsSiteTag: 'tag1' };
const APP = {
  id: 'acme-app',
  name: 'Acme',
  appleId: '1234567',
  playPackage: 'com.acme.app',
  frameworkReports: ['Notification Summary Engagement'],
};
const END = '2026-10-18';
const NOW = new Date('2026-10-20T04:00:00Z');
const CUT = /^(rows: |referrers: )?Only the first \d+ rows are returned/;

const config = (): SearchkeepConfig =>
  loadConfig({ SITES: JSON.stringify([SITE]), APPS: JSON.stringify([APP]), CLOUDFLARE_ACCOUNT_ID: 'acct' });
const lastDays = (n: number) => eachDay({ start: addDays(END, -(n - 1)), end: END });

export function rangeContract(name: string, makeStore: () => Promise<Store>): void {
  describe(`Store contract (long ranges): ${name}`, () => {
    let store: Store;
    beforeEach(async () => {
      store = await makeStore();
      await store.syncSites([SITE]);
    });
    const ctx = () => ({ store, config: config(), clients: {} as SourceClients, now: () => NOW });

    describe('sites', () => {
      it('returns every day of a crawler series, and totals that count the rows a limit cut', async () => {
        const rows: CrawlerRequestInput[] = lastDays(600).flatMap((date) => [
          { date, crawler: 'GPTBot', operator: 'OpenAI', purpose: 'training', path: '/a', status: 200, requests: 5 },
          { date, crawler: 'PerplexityBot', operator: 'Perplexity', purpose: 'search', path: '/b', status: 200, requests: 1 },
        ]);
        await store.writeCrawlerRequests('acme', rows);

        const daily = await aiCrawlers(ctx(), { days: 600, groupBy: ['date'] });
        expect(daily.rows).toHaveLength(600);
        expect(daily.rows.at(-1)).toEqual({ date: END, requests: 6 });
        expect(daily.totalRequests).toBe(3600);
        expect(daily.notes).toEqual([]);

        // Split by purpose, a series may have several rows a day.
        const split = await aiCrawlers(ctx(), { days: 600, groupBy: ['purpose', 'date'], limit: 5000 });
        expect(split.rows).toHaveLength(1200);

        const top = await aiCrawlers(ctx(), { days: 600, groupBy: ['crawler'], limit: 1 });
        expect(top.rows).toEqual([{ crawler: 'GPTBot', requests: 3000 }]);
        expect(top.totalRequests).toBe(3600);
        expect(top.notes).toEqual([expect.stringMatching(CUT)]);

        // The total keeps the filters.
        const filtered = await aiCrawlers(ctx(), { days: 600, groupBy: ['date'], crawler: 'GPTBot', limit: 10 });
        expect(filtered.rows).toHaveLength(10);
        expect(filtered.totalRequests).toBe(3000);

        // A nonsensical window is the shortest one, not an error.
        expect((await aiCrawlers(ctx(), { days: -5 })).range).toEqual({ start: END, end: END });
      });

      it('counts every crawler on the overview, also those not listed', async () => {
        await store.writeCrawlerRequests(
          'acme',
          Array.from({ length: 12 }, (_, i) => ({
            date: END,
            crawler: `Bot${i}`,
            operator: 'Acme',
            purpose: 'other' as const,
            path: '/',
            status: 200,
            requests: 10,
          })),
        );
        const { crawlers } = await overview(ctx(), {});
        expect(crawlers.top).toHaveLength(10);
        expect(crawlers.total).toBe(120);
      });

      it('returns every day of a referral series', async () => {
        await store.writeWebAnalytics(
          'acme',
          lastDays(600).map((date) => ({ date, path: '/a', refererHost: 'chatgpt.com', visits: 1, pageViews: 2 })),
        );
        const daily = await aiReferrals(ctx(), { days: 600, groupBy: ['date'] });
        expect(daily.rows).toHaveLength(600);
        expect(daily.rows.at(-1)).toMatchObject({ date: END, visits: 1 });
        expect(daily.notes).toHaveLength(1);
        const cut = await aiReferrals(ctx(), { days: 600, groupBy: ['date'], limit: 5 });
        expect(cut.rows).toHaveLength(5);
        expect(cut.notes[0]).toMatch(CUT);
      });

      it('reports all traffic of a site: totals, days, pages and referrers', async () => {
        const row = { path: '/a', refererHost: '', visits: 1, pageViews: 1 };
        await store.writeWebAnalytics('acme', [
          ...lastDays(20).map((date) => ({ ...row, date })),
          { date: END, path: '/b', refererHost: 'www.google.com', visits: 9, pageViews: 9 },
          { date: END, path: '/b', refererHost: 'chatgpt.com', visits: 3, pageViews: 3 },
          { date: END, path: '/b', refererHost: 'docs.acme.com', visits: 2, pageViews: 2 },
          // A click inside the site: a page view, not a visit.
          { date: END, path: '/c', refererHost: 'acme.com', visits: 0, pageViews: 7 },
        ]);
        const week = await siteTraffic(ctx(), { days: 7 });
        expect(week.range).toEqual({ start: addDays(END, -6), end: END });
        expect(week.previousRange).toEqual({ start: addDays(END, -13), end: addDays(END, -7) });
        expect(week.totals).toEqual({ visits: 21, pageViews: 28 });
        expect(week.previous).toEqual({ visits: 7, pageViews: 7 });
        expect(week.series).toHaveLength(14);
        expect(week.series.at(-1)).toEqual({ date: END, visits: 15, pageViews: 22 });
        expect(week.pages).toEqual([
          { path: '/b', visits: 14, pageViews: 14 },
          { path: '/a', visits: 7, pageViews: 7 },
          { path: '/c', visits: 0, pageViews: 7 },
        ]);
        expect(week.referrers).toEqual([
          { refererHost: 'www.google.com', kind: 'other', visits: 9, pageViews: 9 },
          { refererHost: '', kind: 'direct', visits: 7, pageViews: 7 },
          { refererHost: 'chatgpt.com', kind: 'ai', assistant: 'ChatGPT', visits: 3, pageViews: 3 },
          { refererHost: 'docs.acme.com', kind: 'own', visits: 2, pageViews: 2 },
        ]);

        // Search-only options do not apply: Bing's would align the window to whole weeks.
        expect(await siteTraffic(ctx(), { days: 7, source: 'bing' } as { days: number })).toEqual(week);

        // The previous period is stored only in part: no comparison.
        const partial = await siteTraffic(ctx(), { days: 14 });
        expect(partial).toMatchObject({ previousRange: null, previous: null });
        expect(partial.series).toHaveLength(14);
        // A longer window starts on the first stored day; the totals cover rows the limit cut.
        const all = await siteTraffic(ctx(), { days: 600, limit: 1 });
        expect(all.range).toEqual({ start: addDays(END, -19), end: END });
        expect(all.totals).toEqual({ visits: 34, pageViews: 41 });
        expect(all.pages).toHaveLength(1);
        expect(all.referrers).toHaveLength(1);
        expect(all.notes.slice(0, 2)).toEqual([expect.stringMatching(/^pages: Only the first 1 /), expect.stringMatching(CUT)]);
      });

      it('has no traffic without Web Analytics, and says why', async () => {
        const res = await siteTraffic(ctx(), {});
        expect(res).toMatchObject({ totals: { visits: 0, pageViews: 0 }, previous: null, series: [], pages: [], referrers: [] });
        expect(res.notes[0]).toMatch(/No Web Analytics data is stored yet/);
        const bare = { ...ctx(), config: loadConfig({ SITES: JSON.stringify([{ id: 'acme', domain: 'acme.com' }]) }) };
        await expect(siteTraffic(bare, {})).rejects.toMatchObject({ code: 'not_configured' });
      });

      it('has the newest days on the overview of a long range', async () => {
        await store.writeSearchFacts(
          'acme',
          'gsc',
          lastDays(1000).map((date) => ({ date, kind: 'total' as const, clicks: 1, impressions: 10, position: 5 })),
        );
        const res = await overview(ctx(), { days: 500 });
        const gsc = res.search.find((s) => s.source === 'gsc')!;
        expect(gsc.series).toHaveLength(1000);
        expect(gsc.series.at(-1)!.date).toBe(END);
        const perf = await queryPerformance(ctx(), { dimensions: ['date'], days: 1000 });
        expect(perf.rows).toHaveLength(1000);
      });
    });

    describe('apps', () => {
      const daily = (dates: string[], extra: Partial<AppStoreDailyInput>): AppStoreDailyInput[] =>
        dates.map((date) => ({ date, territory: 'US', source: 'search', ...extra }) as AppStoreDailyInput);

      it('returns every day of the stability trend for both stores', async () => {
        const dates = lastDays(300);
        await store.writeAppVitals(APP.id, 'apple', {
          metrics: ['crashes'],
          rows: dates.map((date) => ({ date, version: '', crashes: 1 })),
        });
        await store.writeAppVitals(APP.id, 'play', {
          metrics: ['crashRate'],
          rows: dates.map((date) => ({ date, version: '', crashRate: 0.01 })),
        });
        const res = await appStability(ctx(), { start: dates[0]!, end: END });
        expect(res.rows).toHaveLength(600);
        expect(res.rows.slice(-2).map((r) => [r.store, r.date])).toEqual([
          ['apple', END],
          ['play', END],
        ]);
        const cut = await appStability(ctx(), { start: dates[0]!, end: END, limit: 10 });
        expect(cut.rows).toHaveLength(10);
        expect(cut.notes.some((n) => CUT.test(n))).toBe(true);
      });

      it('returns every period of a performance series, and says when rows were cut', async () => {
        const dates = lastDays(90);
        await store.writeAppStoreDaily(APP.id, 'apple', {
          metrics: ['downloads'],
          shape: 'cross',
          dates,
          rows: [...daily(dates, { downloads: 2 }), ...daily(dates, { territory: 'GB', downloads: 1 })],
        });
        const byDay = await appPerformance(ctx(), { days: 90, groupBy: ['date'] });
        expect(byDay.rows).toHaveLength(90);
        expect(byDay.rows!.at(-1)).toMatchObject({ date: END, downloads: 3 });
        expect(byDay.notes.some((n) => CUT.test(n))).toBe(false);
        const byTerritory = await appPerformance(ctx(), { days: 90, groupBy: ['territory'], limit: 1 });
        expect(byTerritory.rows).toHaveLength(1);
        expect(byTerritory.notes.some((n) => CUT.test(n))).toBe(true);
      });

      it('shows the current Google Play rating of an app with ratings from many countries', async () => {
        const dates = lastDays(90);
        const countries = Array.from({ length: 120 }, (_, i) => `C${i}`);
        await store.writeAppRatings(
          APP.id,
          'play',
          dates.flatMap((date, i) => [
            { date, territory: '*', average: 4 + i / 1000 },
            ...countries.map((territory) => ({ date, territory, average: 3 })),
          ]),
        );
        const res = await appReviews(ctx(), { store: 'play', start: dates[0]!, end: END });
        expect(res.summary[0]!.rating).toMatchObject({ date: END, territory: '*', average: 4.089 });
        expect(res.summary[0]!.ratingSeries).toHaveLength(90);
        // Too many rows for one read: the newest are kept, oldest first.
        const all = await store.queryAppRatings({ appId: APP.id, range: { start: dates[0]!, end: END } });
        expect(all.length).toBeLessThan(90 * 121);
        expect(all.at(-1)!.date).toBe(END);
        expect(all[0]!.date > dates[0]!).toBe(true);
      });

      it('lists the newest refunds of an app with many sales', async () => {
        const dates = lastDays(60);
        const rows: AppProductInput[] = dates.flatMap((date) =>
          Array.from({ length: 90 }, (_, i) => ({
            date,
            product: 'Pro',
            purchaseType: 'iap',
            territory: `C${i}`,
            purchases: 1,
            refunds: 0,
            proceedsCents: 100,
            refundProceedsCents: 0,
            salesCents: 100,
          })),
        );
        rows.push({ ...rows.at(-1)!, territory: 'US', purchases: 0, refunds: 1, proceedsCents: -100, refundProceedsCents: 100 });
        await store.writeAppProducts(APP.id, dates, rows);
        const res = await appRevenue(ctx(), { start: dates[0]!, end: END });
        expect(res.refunds).toEqual([
          { source: 'analytics', date: END, product: 'Pro', territory: 'US', refunds: 1, refundedProceeds: 1, currency: 'USD' },
        ]);
      });

      it('has the newest days of a long subscription trend', async () => {
        const dates = lastDays(400);
        await store.writeAppSubscriptionMetrics(APP.id, {
          kind: 'event',
          dates,
          rows: dates.flatMap((date) =>
            Array.from({ length: 30 }, (_, i) => ({
              date,
              metric: i === 0 ? 'free_trial_starts' : `other_${i}`,
              metricGroup: 'x',
              product: 'Pro',
              offerType: '',
              territory: 'US',
              source: 'search',
              count: 1,
            })),
          ),
        });
        const res = await appSubscriptions(ctx(), { store: 'apple', start: dates[0]!, end: END });
        expect(res.appStore!.series).toHaveLength(400);
        expect(res.appStore!.series.at(-1)).toMatchObject({ date: END, trialStarts: 1 });
      });

      it('keeps the newest rows of a Framework Usage report', async () => {
        const dates = lastDays(60);
        const report = 'notification_summary_engagement';
        const rows: AppFrameworkInput[] = dates.map((date) => ({ date, dims: { device: 'iPhone' }, metrics: { counts: 1 } }));
        await store.writeAppFramework(APP.id, report, dates, rows);
        const newest = await store.queryAppFramework(APP.id, report, { start: dates[0]!, end: END }, 2);
        expect(newest.map((x) => x.date)).toEqual([addDays(END, -1), END]);
        const byDay = await appFrameworkReport(ctx(), {
          report: APP.frameworkReports[0]!,
          start: dates[0]!,
          end: END,
          groupBy: ['date'],
        });
        expect(byDay.rows).toHaveLength(60);
      });

      it('does not write unchanged product page rows again', async () => {
        const w = {
          level: 'type' as const,
          metrics: ['impressions' as const],
          dates: [END],
          rows: [{ date: END, pageType: 'product_page', pageTitle: '', impressions: 5 }],
        };
        expect(await store.writeAppPages(APP.id, w)).toBe(1);
        expect(await store.writeAppPages(APP.id, w)).toBe(0);
        expect(await store.writeAppPages(APP.id, { ...w, rows: [{ ...w.rows[0]!, impressions: 6 }] })).toBe(1);
      });

      describe('anomalies', () => {
        const write = (rows: AppStoreDailyInput[], metrics: Array<'downloads' | 'impressions'> = ['downloads']) =>
          store.writeAppStoreDaily(APP.id, 'apple', { metrics, shape: 'cross', dates: [], rows });
        const flagged = async (days = 28) =>
          ((await appPerformance(ctx(), { store: 'apple', days })).anomalies ?? []).map((a) => [a.date, a.metric, a.median28]);

        it('does not flag the first days of an app, which have nothing to compare with', async () => {
          await write(daily(lastDays(20), { downloads: 500 }));
          expect(await flagged()).toEqual([]);
        });

        it('does not flag a metric that only began to be reported', async () => {
          await write(daily(lastDays(60), { downloads: 500 }));
          for (const n of [6, 10]) {
            await write(daily(lastDays(n), { downloads: 500, impressions: 5000 }), ['downloads', 'impressions']);
            expect(await flagged()).toEqual([]);
          }
        });

        it('flags a spike of an app that had nothing for weeks', async () => {
          const spike = addDays(END, -5);
          await write([...daily([addDays(END, -80)], { downloads: 3 }), ...daily([spike], { downloads: 400 })]);
          expect(await flagged()).toEqual([[spike, 'downloads', 0]]);
        });

        it('compares with the days stored so far when there are fewer than 28', async () => {
          await write(daily(lastDays(20), { downloads: 10 }));
          await write(daily([END], { downloads: 9000 }));
          expect(await flagged()).toEqual([[END, 'downloads', 10]]);
        });
      });
    });
  });
}
