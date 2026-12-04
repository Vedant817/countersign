import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { randomBytes } from 'node:crypto'
import { isolatedDatabase } from '../../../packages/db/test/support/isolated-database'
import { findUserByEmail, listSecurityEvents } from '@countersign/db'
import { POST as signup } from '@/app/api/auth/signup/route'
import { POST as login } from '@/app/api/auth/login/route'

const cookies = vi.hoisted(() => new Map<string, string>())
vi.unmock('@/lib/security-audit-store')
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (cookies.has(name) ? { name, value: cookies.get(name)! } : undefined),
    set: (name: string, value: string) => {
      cookies.set(name, value)
    },
  }),
}))
let dispose: (() => Promise<void>) | undefined
beforeAll(async () => {
  vi.stubEnv('PUBLIC_BASE_URL', 'http://localhost')
  if (process.env['DATABASE_URL']) {
    dispose = await isolatedDatabase()
    vi.stubEnv('SESSION_SECRET', randomBytes(32).toString('hex'))
  }
})
afterAll(async () => {
  await dispose?.()
  vi.unstubAllEnvs()
})

describe.skipIf(!process.env['DATABASE_URL'])(
  'real sign-in writes security rows to PostgreSQL',
  () => {
    it('records successful and failed credentials without email/password/cookie values', async () => {
      const email = `security-${crypto.randomUUID()}@example.test`
      const password = randomBytes(24).toString('hex')
      const request = (body: unknown) =>
        new Request('http://localhost/api/auth/login', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: 'http://localhost',
            'x-forwarded-for': '127.0.0.1',
            'user-agent': 'SecurityAuditLiveTest',
          },
          body: JSON.stringify(body),
        })
      const registered = await signup(
        new Request('http://localhost/api/auth/signup', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email, password }),
        }),
      )
      expect(registered.status).toBe(200)
      const success = await login(request({ email, password }))
      expect(success.status).toBe(200)
      const failure = await login(request({ email, password: `${password}wrong` }))
      expect(failure.status).toBe(401)
      const user = await findUserByEmail(email)
      if (!user.ok || !user.value) throw new Error('The test account was not created')
      const rows = await listSecurityEvents({ action: 'auth.sign_in' })
      expect(rows.ok).toBe(true)
      if (!rows.ok) throw new Error(rows.error.code)
      expect(rows.value).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            actor: user.value.id,
            outcome: 'SUCCESS',
            source: 'http',
            ip_hash: expect.stringMatching(/^[a-f0-9]{64}$/u),
            user_agent_hash: expect.stringMatching(/^[a-f0-9]{64}$/u),
          }),
          expect.objectContaining({ actor: 'anonymous', outcome: 'DENIED', source: 'http' }),
        ]),
      )
      const serialized = JSON.stringify(rows.value)
      expect(serialized).not.toContain(password)
      expect(serialized).not.toContain(email)
      expect(serialized).not.toContain('127.0.0.1')
      expect(serialized).not.toContain('SecurityAuditLiveTest')
      console.info(
        'Live security audit: successful and failed sign-in rows verified in fresh PostgreSQL.',
      )
    })
  },
)
