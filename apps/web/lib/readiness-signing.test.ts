import { createServer } from 'node:http'
import { once } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { readinessDependencies } from './readiness'

afterEach(() => vi.unstubAllEnvs())

it.each([
  { status: 200, body: '{"ok":true,"version":"private"}', expected: true },
  { status: 200, body: '{"ok":false}', expected: false },
  { status: 503, body: 'private error', expected: false },
])(
  'checks the signing service over HTTP: $status $expected',
  async ({ status, body, expected }) => {
    const server = createServer((request, response) => {
      expect(request.url).toBe('/v1/status')
      response.writeHead(status, { 'content-type': 'application/json' }).end(body)
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('No HTTP listener')
    vi.stubEnv('VI_SERVICE_URL', `http://127.0.0.1:${address.port}`)
    try {
      expect(await readinessDependencies.signing()).toBe(expected)
    } finally {
      server.close()
      server.closeAllConnections()
      await once(server, 'close')
    }
  },
)

it('reports not-ready when the actual DB connection fails', async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://127.0.0.1:1/unreachable')
  expect(await readinessDependencies.database()).toEqual({ database: false, migrations: false })
})
