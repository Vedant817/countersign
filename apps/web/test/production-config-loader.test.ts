import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

it('loads the actual Next production-server config without a TS bundler hook', () => {
  const result = spawnSync(
    process.execPath,
    [
      '-e',
      `
    const loadConfig = require('next/dist/server/config').default;
    loadConfig('phase-production-server', process.cwd())
      .then(() => console.info('production config loaded'))
      .catch(error => { console.error(error.code || error.message); process.exitCode = 1; });
  `,
    ],
    {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: { ...process.env, NODE_ENV: 'production' },
      encoding: 'utf8',
    },
  )
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain('production config loaded')
})
