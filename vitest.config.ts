import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // Unit tests never load the real `electron` module: its entry point downloads the Electron binary
    // on first use. See tests/vitest/electron-stub.ts.
    alias: { electron: fileURLToPath(new URL('./tests/vitest/electron-stub.ts', import.meta.url)) },
  },
  test: {
    include: ['packages/*/src/**/*.test.ts', 'apps/desktop/src/**/*.test.ts'],
    environment: 'node',
    // Installs the Electron binary once, before any worker, when it is missing (licenses.test.ts reads its license files).
    globalSetup: ['tests/vitest/global-setup.ts'],
    // `pnpm coverage`: which lines the unit tests run (V8's own counters). A report, not a gate:
    // there is no percentage to reach; it shows whether the paths that keep recordings and
    // projects safe are exercised. HTML report in out/coverage (git-ignored).
    coverage: {
      provider: 'v8',
      include: ['apps/desktop/src/main/**/*.ts', 'apps/desktop/src/shared/**/*.ts', 'apps/desktop/src/renderer/**/*.ts', 'packages/*/src/**/*.ts'],
      exclude: ['**/*.test.ts', '**/__fixtures__/**', '**/*.d.ts'],
      reporter: ['text-summary', 'text', 'html', 'json-summary'],
      reportsDirectory: 'out/coverage',
    },
  },
});
