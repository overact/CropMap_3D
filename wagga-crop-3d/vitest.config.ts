import { mergeConfig, defineConfig } from 'vitest/config';
import viteConfig from './vite.config';

/**
 * Unit-test config. Playwright e2e specs (tests/*.spec.ts) are NOT vitest
 * tests — they need @playwright/test + a running dev server and are executed
 * by `playwright test`, so vitest excludes them here.
 */
export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      exclude: [
        '**/node_modules/**',
        '**/dist/**',
        '**/cypress/**',
        '**/.{idea,git,cache,output,temp}/**',
        '**/*.spec.ts', // Playwright e2e specs
      ],
    },
  }),
);
