/**
 * D1 bills rows read and rows written, and the free plan caps both per day (5 million read,
 * 100,000 written). SQLite on D1 has no planner statistics, so a query that looks like an index
 * seek can still read every row of a site. These tests pin the cost of the queries that run on
 * every sync pass or dashboard load, on data sizes a real site reaches.
 */
import { describe, expect, it } from 'vitest';
import { D1Store } from '../src/store.js';
import { freshD1, meteredD1 } from './helpers.js';

/** Inserts `n` rows produced by a recursive CTE counter `i` (0..n-1) with one statement. */
async function seed(db: D1Database, n: number, insert: string): Promise<void> {
  await db.prepare(`WITH RECURSIVE c(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM c WHERE i < ${n - 1}) ${insert}`).run();
}

/** ISO date `i` days after 2026-01-01, as SQL. */
const day = (i: string) => `date('2026-01-01', '+' || (${i}) || ' days')`;

describe('D1 cost', () => {
  it('finds the queries left to classify without reading every classified query', async () => {
    const d1 = await freshD1();
    await seed(d1, 20_000, `INSERT INTO queries (site_id, text, is_brand, brand_version) SELECT 'acme', 'q' || i, 0, 'v2' FROM c`);
    const { db, cost } = meteredD1(d1);
    const store = new D1Store(db);

    expect(await store.listQueriesForBrandClassification('acme', 'v2', 4_000)).toEqual([]);
    expect(cost.rowsRead).toBeLessThan(20);

    await d1.prepare(`INSERT INTO queries (site_id, text) VALUES ('acme', 'new 1'), ('acme', 'new 2')`).run();
    await d1.prepare(`UPDATE queries SET brand_version = 'v1' WHERE text IN ('q1', 'q2')`).run();
    await d1.prepare(`UPDATE queries SET brand_version = 'v3' WHERE text = 'q3'`).run();
    const left = await store.listQueriesForBrandClassification('acme', 'v2', 4_000);
    expect(left.map((q) => q.text).sort()).toEqual(['new 1', 'new 2', 'q1', 'q2', 'q3']);
    expect(await store.listQueriesForBrandClassification('acme', 'v2', 3)).toHaveLength(3);
    expect(cost.rowsRead).toBeLessThan(100);
  });

  it('reads first and last dates of a site with index seeks', async () => {
    const d1 = await freshD1();
    await seed(d1, 30_000, `INSERT INTO web_analytics SELECT 'acme', ${day('i / 1000')}, i % 1000, '', 1, 1 FROM c`);
    await seed(
      d1,
      30_000,
      `INSERT INTO ai_crawler_requests (site_id, date, crawler, operator, purpose, page_id, status, requests) SELECT 'acme', ${day('i / 1000')}, 'GPTBot', 'OpenAI', 'training', i % 1000, 200, 1 FROM c`,
    );
    await seed(
      d1,
      30_000,
      `INSERT INTO search_crawler_requests (site_id, date, crawler, operator, purpose, page_id, status, requests) SELECT 'acme', ${day('i / 1000')}, 'Googlebot', 'Google', 'search', i % 1000, 200, 1 FROM c`,
    );
    await seed(
      d1,
      3_000,
      `INSERT INTO ai_citations (site_id, date, page_id, surface, citations) SELECT 'acme', ${day('i / 100')}, i % 100, 'bing_copilot', 1 FROM c`,
    );
    const { db, cost } = meteredD1(d1);
    const store = new D1Store(db);

    const cov = await store.coverage('acme');
    expect(cov.find((c) => c.dataset === 'web_analytics')).toMatchObject({ firstDate: '2026-01-01', lastDate: '2026-01-30' });
    expect(cov.find((c) => c.dataset === 'ai_crawlers')).toMatchObject({ firstDate: '2026-01-01', lastDate: '2026-01-30' });
    expect(cov.find((c) => c.dataset === 'search_crawlers')).toMatchObject({ firstDate: '2026-01-01', lastDate: '2026-01-30' });
    expect(cov.find((c) => c.dataset === 'ai_citations')).toMatchObject({ firstDate: '2026-01-01', lastDate: '2026-01-30' });
    expect(cov.find((c) => c.source === 'gsc')).toMatchObject({ firstDate: null, lastDate: null, days: 0 });
    expect(cost.rowsRead).toBeLessThan(100);
  });

  it('reads first and last dates of an app with index seeks', async () => {
    const d1 = await freshD1();
    await seed(
      d1,
      60_000,
      `INSERT INTO app_store_daily (app_id, store, date, territory, source) SELECT 'p', CASE WHEN i % 2 = 0 THEN 'apple' ELSE 'play' END, ${day('i / 2000')}, 'T' || (i % 2000), 'search' FROM c`,
    );
    await seed(
      d1,
      20_000,
      `INSERT INTO app_subscription_metrics_daily (app_id, store, kind, date, metric, product, territory, source, count) SELECT 'p', 'apple', CASE WHEN i % 2 = 0 THEN 'state' ELSE 'event' END, ${day('i / 1000')}, 'm', 'prod', 'T' || (i % 1000), '*', 1 FROM c`,
    );
    await d1.prepare(`INSERT INTO app_search_terms (app_id, date, term) VALUES ('p', '2026-01-05', 'x'), ('p', '2026-01-09', 'y')`).run();
    // Reviews from one store only: the other store's dates must not walk the review history.
    await seed(
      d1,
      10_000,
      `INSERT INTO app_reviews (app_id, store, id, created_at, date, rating) SELECT 'p', 'play', 'r' || i, ${day('i / 500')}, ${day('i / 500')}, 5 FROM c`,
    );
    const { db, cost } = meteredD1(d1);
    const store = new D1Store(db);

    const cov = await store.appCoverage('p');
    expect(cov.filter((c) => c.dataset === 'store')).toEqual([
      { appId: 'p', store: 'apple', dataset: 'store', firstDate: '2026-01-01', lastDate: '2026-01-30' },
      { appId: 'p', store: 'play', dataset: 'store', firstDate: '2026-01-01', lastDate: '2026-01-30' },
    ]);
    expect(cov.find((c) => c.dataset === 'subscription_metrics')).toMatchObject({
      store: 'apple',
      firstDate: '2026-01-01',
      lastDate: '2026-01-20',
    });
    expect(cov.find((c) => c.dataset === 'search_terms')).toMatchObject({ store: 'play', firstDate: '2026-01-05', lastDate: '2026-01-09' });
    expect(cov.filter((c) => c.dataset === 'reviews')).toEqual([
      { appId: 'p', store: 'play', dataset: 'reviews', firstDate: '2026-01-01', lastDate: '2026-01-20' },
    ]);
    expect(cost.rowsRead).toBeLessThan(200);
  });

  it('reads Apple Ads impression share in one pass over the range', async () => {
    const d1 = await freshD1();
    // 60 days × 600 terms; every term is reported every day.
    await seed(
      d1,
      36_000,
      `INSERT INTO app_ads_share_daily (app_id, date, territory, term, low_share, high_share, popularity) SELECT 'p', ${day('i / 600')}, 'US', 't' || (i % 600), 0.1, 0.2, i % 600 FROM c`,
    );
    // One term was last reported before the range ends.
    await d1.prepare(`DELETE FROM app_ads_share_daily WHERE term = 't5' AND date > '2026-02-10'`).run();
    const { db, cost } = meteredD1(d1);
    const store = new D1Store(db);

    const rows = await store.queryAppAdsShare({ appId: 'p', range: { start: '2026-01-31', end: '2026-03-01' }, limit: 1_000 });
    expect(rows).toHaveLength(600);
    expect(rows.every((r) => r.date === (r.term === 't5' ? '2026-02-10' : '2026-03-01'))).toBe(true);
    // 30 days × 600 terms in the range: about one read per row, not one walk through history per row.
    expect(cost.rowsRead).toBeLessThan(40_000);
  });

  it('trims old sync runs without reading the ones it keeps', async () => {
    const d1 = await freshD1();
    await seed(d1, 600, `INSERT INTO sync_runs (started_at, trigger, status) SELECT '2026-01-01T00:00:00Z', 'cron', 'ok' FROM c`);
    const { db, cost } = meteredD1(d1);
    const store = new D1Store(db);

    await store.startSyncRun({ startedAt: '2026-01-02T00:00:00Z', trigger: 'cron', status: 'running', rowsWritten: 0 });
    expect((await d1.prepare('SELECT COUNT(*) AS n FROM sync_runs').first<{ n: number }>())?.n).toBe(500);
    const reset = cost.rowsRead;
    await store.startSyncRun({ startedAt: '2026-01-02T00:15:00Z', trigger: 'cron', status: 'running', rowsWritten: 0 });
    expect((await d1.prepare('SELECT COUNT(*) AS n FROM sync_runs').first<{ n: number }>())?.n).toBe(500);
    expect(cost.rowsRead - reset).toBeLessThan(20);
  });

  it('reports the rows D1 bills as written, index entries included', async () => {
    const store = new D1Store(await freshD1());
    const before = store.billedRowsWritten();
    const changed = await store.writeSearchFacts(
      'acme',
      'gsc',
      Array.from({ length: 1_000 }, (_, i) => ({ date: '2026-10-01', kind: 'page' as const, page: `/p${i}`, clicks: 1, impressions: 2 })),
    );
    expect(changed).toBeGreaterThanOrEqual(1_000);
    // The fact table has a primary key, pages one unique index.
    expect(store.billedRowsWritten() - before).toBeGreaterThanOrEqual(3 * 1_000);
  });

  it('bills two rows per new Search Console row: the row and its primary key, no other index', async () => {
    const store = new D1Store(await freshD1());
    const rows = (date: string) =>
      Array.from({ length: 1_000 }, (_, i) => ({ date, kind: 'page' as const, page: `/p${i}`, clicks: 1, impressions: 2 }));
    await store.writeSearchFacts('acme', 'gsc', rows('2026-10-01'));
    // The pages exist now, so only the facts of the new day are written (plus a row or two of the
    // page and query lookups); with the two old `search_facts` indexes it was 4 per row.
    const before = store.billedRowsWritten();
    await store.writeSearchFacts('acme', 'gsc', rows('2026-10-02'));
    const billed = store.billedRowsWritten() - before;
    expect(billed).toBeGreaterThanOrEqual(2 * 1_000);
    expect(billed).toBeLessThan(2 * 1_000 + 10);
  });

  it('rewrites only the changed rows of a Google Play monthly file read again', async () => {
    const store = new D1Store(await freshD1());
    const days = Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`);
    const subs = days.flatMap((date) =>
      Array.from({ length: 50 }, (_, t) => ({
        date,
        territory: `T${t}`,
        product: 'pro',
        basePlan: 'monthly',
        newSubscriptions: 2,
        canceledSubscriptions: 1,
        activeSubscriptions: 40,
      })),
    );
    const earnings = days.flatMap((date) =>
      Array.from({ length: 50 }, (_, t) => ({ date, territory: `T${t}`, purchases: 3, proceedsCents: 300, salesCents: 400 })),
    );
    await store.writeAppSubscriptions('p', 'pro', days, subs);
    await store.writeAppEarningsFile('p', 'earnings_202611.zip', earnings);

    // The same files again, with one changed row and one row gone.
    const before = store.billedRowsWritten();
    const subs2 = subs.slice(1).map((r, i) => (i === 0 ? { ...r, activeSubscriptions: 41 } : r));
    expect(await store.writeAppSubscriptions('p', 'pro', days, subs2)).toBe(subs2.length);
    const earnings2 = earnings.slice(1).map((r, i) => (i === 0 ? { ...r, purchases: 4 } : r));
    expect(await store.writeAppEarningsFile('p', 'earnings_202611.zip', earnings2)).toEqual(days);
    // Two changed and two removed rows, with their index entries: not 3,000 rows again.
    expect(store.billedRowsWritten() - before).toBeLessThan(20);

    const firstDay = await store.queryAppSubscriptions({
      appId: 'p',
      range: { start: '2026-11-01', end: '2026-11-01' },
      dimensions: ['date'],
    });
    expect(firstDay).toEqual([
      { date: '2026-11-01', newSubscriptions: 2 * 49, canceledSubscriptions: 49, activeSubscriptions: 40 * 48 + 41 },
    ]);
    const summed = await store.sumAppEarnings('p', ['2026-11-01']);
    expect(summed.reduce((n, r) => n + r.purchases, 0)).toBe(3 * 48 + 4);
  });
});
