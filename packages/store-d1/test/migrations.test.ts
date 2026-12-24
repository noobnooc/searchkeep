import { describe, expect, it } from 'vitest';
import { applyMigrations } from '../src/migrate.js';
import { MIGRATIONS } from '../src/migrations.generated.js';
import { D1Store } from '../src/store.js';
import { git, migrationsBase } from '../scripts/migrations-base.mjs';
import { freshD1 } from './helpers.js';

const base = migrationsBase();

/** Migrations merged at the base commit, which users may already have applied. */
function mergedMigrations(commit: string): Array<{ name: string; sql: string }> {
  return git('ls-tree', '--name-only', commit, 'migrations/')
    .split('\n')
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => ({ name: f.replace(/^migrations\//, ''), sql: git('show', `${commit}:./${f}`) }));
}

describe('migrations', () => {
  it('apply on an empty database and are idempotent', async () => {
    const db = await freshD1(false);
    expect(await applyMigrations(db)).toEqual(MIGRATIONS.map((m) => m.name));
    expect(await applyMigrations(db)).toEqual([]);
  });

  it.skipIf(base === null)('apply on top of the merged migrations with data in the database', async () => {
    const db = await freshD1(false);
    const merged = mergedMigrations(base!);
    expect(merged.length).toBeGreaterThan(0);
    await applyMigrations(db, merged);
    await db.prepare("INSERT INTO meta (key, value) VALUES ('seed', '1')").run();
    const mergedNames = new Set(merged.map((m) => m.name));
    expect(await applyMigrations(db)).toEqual(MIGRATIONS.map((m) => m.name).filter((n) => !mergedNames.has(n)));
    const store = new D1Store(db);
    expect(await store.getMeta('seed')).toBe('1');
    await store.syncSites([{ id: 'acme', domain: 'acme.com' }]);
    await store.writeSearchFacts('acme', 'gsc', [{ date: '2026-10-01', kind: 'total', clicks: 1, impressions: 2 }]);
    expect(await store.latestDate('acme', 'gsc')).toBe('2026-10-01');
  });

  it('is compatible with wrangler-applied migrations', async () => {
    const db = await freshD1(false);
    // Simulate `wrangler d1 migrations apply`: same table, same names.
    await db
      .prepare(
        'CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)',
      )
      .run();
    await applyMigrations(db);
    expect(await applyMigrations(db)).toEqual([]);
  });
});
