// The commit whose migrations count as merged. Users deploy `main` whenever they
// sync their fork, so everything on it may already have run on a real database.
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Runs git in `packages/store-d1` and returns its output.
 * @param {...string} args
 * @returns {string}
 */
export function git(...args) {
  return execFileSync('git', args, { cwd: root, stdio: 'pipe' }).toString().trim();
}

/**
 * `MIGRATIONS_BASE` if set (CI sets it), otherwise where this branch left `origin/main`.
 * Returns null when neither exists, for example in a copy without git history. In CI a
 * missing base is an error, so the checks that need it cannot be skipped unnoticed.
 * @returns {string | null}
 */
export function migrationsBase() {
  const explicit = process.env.MIGRATIONS_BASE;
  if (explicit) return git('rev-parse', '--verify', `${explicit}^{commit}`);
  try {
    return git('merge-base', 'HEAD', 'origin/main');
  } catch (err) {
    if (process.env.CI) throw new Error('No base commit to compare migrations with. Set MIGRATIONS_BASE.', { cause: err });
    return null;
  }
}
