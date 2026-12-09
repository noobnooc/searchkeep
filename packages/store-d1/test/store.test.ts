import { afterAll, describe, expect, it } from 'vitest';
import { storeContract } from '@searchkeep/core/testing';
import { D1Store } from '../src/store.js';
import { freshD1 } from './helpers.js';

/**
 * The large fact tables have no secondary indexes (D1 bills each index entry as a row written), so
 * every statement on them must seek by the primary key. The contract tests below record each
 * statement that touches them, with its last bindings, and the plans are checked at the end.
 */
const FACT_TABLES = /\b(search_facts|search_segments|ai_crawler_requests|search_crawler_requests)\b/;
const factStatements = new Map<string, unknown[]>();

function recording(db: D1Database): D1Database {
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'prepare')
        return (sql: string) => {
          const stmt = target.prepare(sql);
          if (!FACT_TABLES.test(sql)) return stmt;
          if (!factStatements.has(sql)) factStatements.set(sql, []);
          return new Proxy(stmt, {
            get(s, p) {
              if (p === 'bind')
                return (...values: unknown[]) => {
                  factStatements.set(sql, values);
                  return s.bind(...values);
                };
              const v = Reflect.get(s, p, s) as unknown;
              return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(s) : v;
            },
          });
        };
      const v = Reflect.get(target, prop, target) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

storeContract('D1', async () => new D1Store(recording(await freshD1())));

afterAll(async () => {
  expect(factStatements.size).toBeGreaterThan(20);
  const db = await freshD1();
  const scans: string[] = [];
  for (const [sql, binds] of factStatements) {
    const plan = await db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .bind(...binds)
      .all<{ detail: string }>();
    // A SCAN of anything but a constant row or json_each() reads a whole table.
    for (const { detail } of plan.results)
      if (detail.startsWith('SCAN ') && detail !== 'SCAN CONSTANT ROW' && !detail.includes('VIRTUAL TABLE'))
        scans.push(`${detail} in: ${sql.replace(/\s+/g, ' ').slice(0, 160)}`);
  }
  expect(scans).toEqual([]);
}, 60_000);

describe('D1Store.isBusy', () => {
  it('recognizes D1 overload errors, also when Drizzle wraps them', async () => {
    const store = new D1Store(await freshD1());
    const overloaded = new Error('D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window');
    expect(store.isBusy(overloaded)).toBe(true);
    expect(store.isBusy(new Error('Failed query: update "sync_runs" set ...', { cause: overloaded }))).toBe(true);
    expect(store.isBusy(new Error('D1_ERROR: no such table: nope'))).toBe(false);
    expect(store.isBusy('nothing')).toBe(false);
  });
});

describe('D1Store.setBrandFlags', () => {
  it('looks up each query by id instead of scanning the site once per id', async () => {
    const d1 = await freshD1();
    let rowsRead = 0;
    // Counts the rows D1 reads for each batch (D1 has no planner statistics, so a bad plan shows here).
    const counting = new Proxy(d1, {
      get(target, prop) {
        if (prop === 'batch')
          return async (statements: D1PreparedStatement[]) => {
            const results = await target.batch(statements);
            for (const r of results) rowsRead += r.meta?.rows_read ?? 0;
            return results;
          };
        const v = Reflect.get(target, prop, target) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
    const store = new D1Store(counting);
    await store.writeSearchFacts(
      'acme',
      'gsc',
      Array.from({ length: 3_000 }, (_, i) => ({
        date: '2026-10-01',
        kind: 'query_page' as const,
        query: `q${i}`,
        page: '/',
        clicks: 1,
        impressions: 1,
      })),
    );
    const batch = await store.listQueriesForBrandClassification('acme', 'v1', 500);
    rowsRead = 0;
    await store.setBrandFlags(
      'acme',
      'v1',
      batch.map((q, i) => ({ id: q.id, isBrand: i % 2 === 0 })),
    );
    // About one row per id. Joining json_each read every query of the site per id (1.5 million here).
    expect(rowsRead).toBeLessThan(5_000);
    expect(await store.listQueriesForBrandClassification('acme', 'v1', 5_000)).toHaveLength(2_500);
  });
});
