import { afterEach, describe, expect, it, vi } from 'vitest'
import { GET as live } from '../app/health/live/route'
import { readinessResponse, type ReadinessDependencies } from './readiness'

const healthy = (): ReadinessDependencies => ({
  configuration: () => true,
  database: async () => ({ database: true, migrations: true }),
  signing: async () => true,
})
afterEach(() => vi.useRealTimers())

describe('minimal health endpoints', () => {
  it('keeps liveness independent of every dependency, including fetch', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must never call'))
    try {
      const response = live()
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ ok: true })
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(fetch).not.toHaveBeenCalled()
    } finally {
      fetch.mockRestore()
    }
  })

  it('reports ready only when configuration, DB, migration history and signer pass', async () => {
    const response = await readinessResponse(healthy())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      ok: true,
      checks: { configuration: true, database: true, migrations: true, signing: true },
    })
  })

  it.each(['configuration', 'database', 'migrations', 'signing'] as const)(
    'fails closed on %s',
    async (failure) => {
      const deps = healthy()
      if (failure === 'configuration') deps.configuration = () => false
      if (failure === 'database')
        deps.database = async () => ({ database: false, migrations: false })
      if (failure === 'migrations')
        deps.database = async () => ({ database: true, migrations: false })
      if (failure === 'signing') deps.signing = async () => false
      const response = await readinessResponse(deps)
      expect(response.status).toBe(503)
      expect((await response.json()).checks[failure]).toBe(false)
    },
  )

  it('hides dependency diagnostics and bounds an unresponsive dependency', async () => {
    vi.useFakeTimers()
    const deps = healthy()
    deps.configuration = () => {
      throw new Error('secret configuration diagnostic')
    }
    deps.database = async () => {
      throw new Error('secret SQL diagnostic')
    }
    deps.signing = () => new Promise(() => {})
    const pending = readinessResponse(deps)
    await vi.advanceTimersByTimeAsync(2_000)
    const response = await pending
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      ok: false,
      checks: { configuration: false, database: false, migrations: false, signing: false },
    })
  })
})
