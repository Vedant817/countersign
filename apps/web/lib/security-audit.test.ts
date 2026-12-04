import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
const sink = vi.hoisted(() => ({
  writeSecurityEvent: vi.fn(async (_input: Record<string, unknown>) => ({ ok: true, value: {} })),
}))
vi.mock('@/lib/security-audit-store', () => sink)
import { setSecurityActor, withSecurityRequest } from './security-audit'
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

describe('request security audit', () => {
  it('keeps concurrent identities separate and logs hashes without credentials or bodies', async () => {
    vi.stubEnv('DATABASE_URL', 'test-connection')
    await Promise.all(
      ['one', 'two'].map(async (label) => {
        const request = new Request('http://localhost/api/auth/login', {
          method: 'POST',
          headers: { 'x-forwarded-for': label, 'user-agent': `browser-${label}` },
          body: 'password=never-log-this',
        })
        await withSecurityRequest(request, async () => {
          setSecurityActor(`usr_${label}`)
          await Promise.resolve()
          return Response.json({ ok: true })
        })
      }),
    )
    expect(sink.writeSecurityEvent).toHaveBeenCalledTimes(2)
    for (const label of ['one', 'two'])
      expect(sink.writeSecurityEvent).toHaveBeenCalledWith({
        actor: `usr_${label}`,
        action: 'auth.sign_in',
        targetId: '/api/auth/login',
        outcome: 'SUCCESS',
        source: 'http',
        ipHash: digest(label),
        userAgentHash: digest(`browser-${label}`),
      })
    expect(JSON.stringify(sink.writeSecurityEvent.mock.calls)).not.toMatch(
      /never-log-this|password|browser-one/u,
    )
  })
  it('records a failed sign-in and rate-limit refusal without claiming a successful authentication', async () => {
    vi.stubEnv('DATABASE_URL', 'test-connection')
    await withSecurityRequest(new Request('http://localhost/api/auth/login'), async () =>
      Response.json({ error: { code: 'CS_UNAUTHENTICATED' } }, { status: 401 }),
    )
    await withSecurityRequest(new Request('http://localhost/api/auth/login'), async () =>
      Response.json({ error: { code: 'CS_RATE_LIMITED' } }, { status: 429 }),
    )
    expect(sink.writeSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({ actor: 'anonymous', action: 'auth.sign_in', outcome: 'DENIED' }),
    )
    expect(sink.writeSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'rate_limit.block', outcome: 'DENIED' }),
    )
    expect(
      sink.writeSecurityEvent.mock.calls.some(
        (call) => (call[0] as { outcome: string }).outcome === 'SUCCESS',
      ),
    ).toBe(false)
  })
})
