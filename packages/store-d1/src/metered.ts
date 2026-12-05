/**
 * D1 bills `rows_written`, which counts every index entry a statement touches: a new row in a
 * table with a primary key and two indexes bills 4 rows, while `changes` reports 1. The daily write
 * budget must count what D1 bills, so the store runs every statement through this wrapper.
 *
 * Only `run()`, `all()` and `batch()` return metadata; `first()` and `raw()` pass through uncounted
 * (the store uses them for reads, and Drizzle for the occasional single-row insert).
 */
export function meterWrites(db: D1Database, add: (rowsWritten: number) => void): D1Database {
  const real = new WeakMap<object, D1PreparedStatement>();
  const passThrough = <T extends object>(target: T, prop: string | symbol) => {
    const v = Reflect.get(target, prop, target) as unknown;
    return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
  };
  const wrap = (stmt: D1PreparedStatement): D1PreparedStatement => {
    const proxy = new Proxy(stmt, {
      get(target, prop) {
        if (prop === 'bind') return (...values: unknown[]) => wrap(target.bind(...values));
        if (prop === 'run' || prop === 'all')
          return async () => {
            const res = await target[prop]();
            add(res.meta?.rows_written ?? 0);
            return res;
          };
        return passThrough(target, prop);
      },
    });
    real.set(proxy, stmt);
    return proxy;
  };
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'prepare') return (sql: string) => wrap(target.prepare(sql));
      if (prop === 'batch')
        return async (statements: D1PreparedStatement[]) => {
          const results = await target.batch(statements.map((s) => real.get(s) ?? s));
          for (const r of results) add(r.meta?.rows_written ?? 0);
          return results;
        };
      return passThrough(target, prop);
    },
  });
}
