import { beforeEach, describe, expect, it, vi } from 'vitest'
import { csError, err, ok } from '@countersign/core'

const auth = vi.hoisted(() => ({ requireBuyer: vi.fn() }))
const service = vi.hoisted(() => ({ issueStepUp: vi.fn(), enrollStepUp: vi.fn() }))
vi.mock('@/lib/auth', () => auth)
vi.mock('@/lib/webauthn-server', () => service)
import { POST as options } from './options/route'
import { POST as register } from './register/route'

const context = { pending: 'sealed-token', prepareId: 'prepare-1' }
const registration = {
  ...context,
  challengeId: 'f6ee9c58-8516-4cde-90dd-ae6c2e094537',
  credential: {
    id: 'YQ',
    rawId: 'YQ',
    type: 'public-key',
    clientExtensionResults: {},
    response: { clientDataJSON: 'Yg', attestationObject: 'Yw' },
  },
}
beforeEach(() => {
  vi.stubEnv('PUBLIC_BASE_URL', 'http://localhost')
  vi.clearAllMocks()
  auth.requireBuyer.mockResolvedValue(ok({ id: 'usr_buyer' }))
  service.issueStepUp.mockResolvedValue(
    ok({ kind: 'authentication', challengeId: 'server-id', options: {} }),
  )
  service.enrollStepUp.mockResolvedValue(ok(undefined))
})

describe.each([
  { name: 'options', handler: options, body: context },
  { name: 'register', handler: register, body: registration },
])('WebAuthn $name', ({ handler, body }) => {
  const request = (payload: unknown = body, origin = 'http://localhost') =>
    new Request('http://localhost/api/webauthn', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
  it('refuses an anonymous request before the service runs', async () => {
    auth.requireBuyer.mockResolvedValue(err(csError('CS_UNAUTHENTICATED', 'Sign in')))
    expect((await handler(request())).status).toBe(401)
    expect(service.issueStepUp).not.toHaveBeenCalled()
    expect(service.enrollStepUp).not.toHaveBeenCalled()
  })
  it('refuses a non-buyer and cross-origin request before the service runs', async () => {
    auth.requireBuyer.mockResolvedValue(err(csError('CS_FORBIDDEN', 'Buyer required')))
    expect((await handler(request())).status).toBe(403)
    expect((await handler(request(body, 'https://evil.example'))).status).toBe(403)
    expect(service.issueStepUp).not.toHaveBeenCalled()
    expect(service.enrollStepUp).not.toHaveBeenCalled()
  })
  it('validates the payload before issuing or binding a credential', async () => {
    expect((await handler(request({}))).status).toBe(400)
    expect(service.issueStepUp).not.toHaveBeenCalled()
    expect(service.enrollStepUp).not.toHaveBeenCalled()
  })
  it('uses the signed-in buyer even if a body claims another identity', async () => {
    expect((await handler(request({ ...body, userId: 'usr_other' }))).status).toBe(200)
    const call = (handler === options ? service.issueStepUp : service.enrollStepUp).mock.calls[0]
    expect(call?.[0]).toBe('usr_buyer')
    expect(call?.[1]).toBe(context.pending)
    expect(call?.[2]).toBe(context.prepareId)
  })
})
