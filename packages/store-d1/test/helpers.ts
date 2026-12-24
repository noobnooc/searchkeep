import { Miniflare } from 'miniflare';
import { afterAll } from 'vitest';
import { applyMigrations } from '../src/migrate.js';

/** Databases per Miniflare: starting one takes longer than a migration run, so tests share it. */
const POOL = 16;
const instances: Miniflare[] = [];
let spare: Array<() => Promise<D1Database>> = [];

afterAll(async () => {
  spare = [];
  await Promise.all(instances.splice(0).map((m) => m.dispose()));
});

function startPool(): void {
  const names = Array.from({ length: POOL }, (_, i) => `DB${i}`);
  const mf = new Miniflare({
    workers: [
      {
        config: {
          name: 'test',
          compatibilityDate: '2026-10-01',
          manifest: {
            mainModule: 'index.js',
            modules: { 'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response(null) } }' } },
          },
          env: Object.fromEntries(names.map((name) => [name, { type: 'd1' as const, id: crypto.randomUUID() }])),
        },
      },
    ],
  });
  instances.push(mf);
  spare = names.map((name) => async () => (await mf.getD1Database(name)) as unknown as D1Database);
}

/** A fresh, empty local D1 database (Miniflare, in memory). */
export async function freshD1(migrate = true): Promise<D1Database> {
  if (spare.length === 0) startPool();
  const db = await spare.pop()!();
  if (migrate) await applyMigrations(db);
  return db;
}

/** Rows D1 reports as read and written; D1 bills both, and the free plan caps them per day. */
export interface D1Cost {
  rowsRead: number;
  rowsWritten: number;
}

/**
 * Wraps a D1 database so every statement adds the rows it read and wrote to `cost`. `first()` runs
 * as `all()` so its metadata is counted too. Statements run through Drizzle's `raw()` are not
 * counted (D1 returns no metadata for them).
 */
export function meteredD1(db: D1Database): { db: D1Database; cost: D1Cost; reset(): void } {
  const cost: D1Cost = { rowsRead: 0, rowsWritten: 0 };
  const add = (meta: { rows_read?: number; rows_written?: number } | undefined) => {
    cost.rowsRead += meta?.rows_read ?? 0;
    cost.rowsWritten += meta?.rows_written ?? 0;
  };
  const real = new WeakMap<object, D1PreparedStatement>();
  const wrap = (stmt: D1PreparedStatement): D1PreparedStatement => {
    const proxy = new Proxy(stmt, {
      get(target, prop) {
        if (prop === 'bind') return (...values: unknown[]) => wrap(target.bind(...values));
        if (prop === 'all' || prop === 'run')
          return async () => {
            const res = await target.all();
            add(res.meta);
            return res;
          };
        if (prop === 'first')
          return async (column?: string) => {
            const res = await target.all<Record<string, unknown>>();
            add(res.meta);
            const row = res.results[0] ?? null;
            return column === undefined || row === null ? row : (row[column] ?? null);
          };
        const v = Reflect.get(target, prop, target) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
    real.set(proxy, stmt);
    return proxy;
  };
  const proxy = new Proxy(db, {
    get(target, prop) {
      if (prop === 'prepare') return (sql: string) => wrap(target.prepare(sql));
      if (prop === 'batch')
        return async (statements: D1PreparedStatement[]) => {
          const results = await target.batch(statements.map((s) => real.get(s) ?? s));
          for (const r of results) add(r.meta);
          return results;
        };
      const v = Reflect.get(target, prop, target) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  return {
    db: proxy,
    cost,
    reset() {
      cost.rowsRead = 0;
      cost.rowsWritten = 0;
    },
  };
}
