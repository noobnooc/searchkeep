import { expect } from 'vitest';
import { freshD1 } from './helpers.js';

/**
 * The large fact tables have no secondary indexes (D1 bills each index entry as a row written), so
 * every statement on them must seek by the primary key. The contract tests record each statement
 * that touches them, with its last bindings, and the plans are checked at the end.
 */
const FACT_TABLES = /\b(search_facts|search_segments|ai_crawler_requests|search_crawler_requests)\b/;

export function recordPlans() {
  const factStatements = new Map<string, unknown[]>();
  return {
    recording(db: D1Database): D1Database {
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
    },
    /** Checks that none of the recorded statements (more than `atLeast`) reads a whole table. */
    async expectSeeks(atLeast: number): Promise<void> {
      expect(factStatements.size).toBeGreaterThan(atLeast);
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
    },
  };
}
