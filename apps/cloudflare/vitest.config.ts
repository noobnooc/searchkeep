import { defineConfig } from 'vitest/config';

export default defineConfig({
  // One tsconfig for every file: test/site-facts.test.ts imports the website's content.ts, whose own
  // tsconfig extends one that SvelteKit generates only on `svelte-kit sync`.
  tsconfig: 'tsconfig.json',
  test: { testTimeout: 30_000, hookTimeout: 30_000 },
});
