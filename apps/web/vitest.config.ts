import { defineConfig, mergeConfig } from 'vitest/config'
import { baseConfig } from '../../vitest.config.base'

/**
 * web: the Next.js app.
 *
 * Two differences from the shared base:
 *  - `environment: 'node'`. Route handlers and server components run on the server; the browser
 *    surface is covered by Playwright (spec §8.5) because jsdom would happily let a WebCrypto or
 *    IndexedDB test pass that a real browser would fail.
 *  - the `@/` path alias from apps/web/tsconfig.json, so tests import exactly what the app imports.
 */
export default mergeConfig(
  baseConfig,
  defineConfig({
    // Next preserves JSX for its compiler; Vitest must compile server-component render tests itself.
    oxc: { jsx: { runtime: 'automatic' } },
    test: {
      name: 'web',
      root: import.meta.dirname,
      environment: 'node',
      setupFiles: ['./test/audit-isolation.ts'],
      include: [
        'test/**/*.{test,spec}.{ts,tsx}',
        'app/**/*.test.{ts,tsx}',
        'lib/**/*.test.{ts,tsx}',
      ],
    },
    resolve: {
      alias: {
        '@': new URL('.', import.meta.url).pathname.replace(/\\/g, '/'),
        // Next aliases `server-only` to an empty module on the server. Vitest does not run Next's
        // bundler, so the same stub keeps a route-handler test from throwing on the marker import.
        'server-only': new URL('./test/server-only-stub.ts', import.meta.url).pathname.replace(
          /\\/g,
          '/',
        ),
      },
    },
  }),
)
