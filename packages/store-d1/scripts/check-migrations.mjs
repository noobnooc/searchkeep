// CI guard: (1) the schema has no changes without a migration, (2) the embedded
// copy is current, (3) migration files are never edited once merged.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { git, migrationsBase } from './migrations-base.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(join(tmpdir(), 'searchkeep-migrations-'));
let failed = false;
try {
  cpSync(join(root, 'migrations'), tmp, { recursive: true });
  const before = readdirSync(tmp).filter((f) => f.endsWith('.sql')).length;
  // drizzle-kit prefixes `--out` with "./", so an absolute path does not resolve.
  const out = relative(root, tmp);
  const run = spawnSync('npx', ['drizzle-kit', 'generate', '--dialect', 'sqlite', '--schema', './src/schema.ts', '--out', out], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const after = readdirSync(tmp).filter((f) => f.endsWith('.sql')).length;
  if (after !== before) {
    console.error('Schema changed without a migration. Run: pnpm --filter @searchkeep/store-d1 run db:generate');
    failed = true;
  } else if (run.status !== 0 || !run.stdout.includes('No schema changes')) {
    // drizzle-kit exits with 0 even when it fails, so only its explicit "no changes" counts.
    console.error(`Could not compare the schema with the migrations:\n${run.stdout ?? ''}${run.stderr ?? ''}${run.error ?? ''}`);
    failed = true;
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

try {
  execFileSync('node', [join(root, 'scripts/embed-migrations.mjs'), '--check'], { stdio: 'inherit' });
} catch {
  failed = true;
}

// Merged migrations are immutable: they may already have run on users' databases.
const base = migrationsBase();
if (base) {
  const changed = git('diff', '--name-only', '--no-renames', '--diff-filter=MDT', base, '--', 'migrations/*.sql');
  if (changed) {
    console.error(`Merged migrations were modified since ${base.slice(0, 7)} (forward-only!):\n${changed}`);
    failed = true;
  }
} else {
  console.warn('Skipped: no origin/main to check merged migrations against.');
}

if (failed) process.exit(1);
console.log('Migrations OK.');
