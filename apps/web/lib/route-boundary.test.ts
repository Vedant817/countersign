import { describe, expect, it, vi } from 'vitest'
import { csError } from '@countersign/core'
import { publicError, routeBoundary } from './route-boundary'

describe('HTTP failure boundary', () => {
  it.each([
    csError('VI_SIGNATURE_MISMATCH', 'SQL private-diagnostic', {
      service_details: { token: 'private-diagnostic' },
    }),
    csError('CS_VALIDATION', 'SQL private-diagnostic', {
      http_status: 400,
      service_details: { token: 'private-diagnostic' },
    }),
  ])('redacts signing-service diagnostics for $code without changing the stable code', (error) => {
    const body = publicError(error)
    expect(body.error.code).toBe(error.code)
    expect(JSON.stringify(body)).not.toMatch(/SQL|private-diagnostic|service_details|token/u)
  })
  it('never exposes a thrown SQL statement, stack or credential', async () => {
    const handler = routeBoundary(async () => {
      throw new Error('SQL SELECT password FROM users; secret-value')
    })
    const response = await handler(new Request('http://localhost/api/example'))
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({
      error: expect.objectContaining({ code: 'CS_INTERNAL', message: expect.any(String) }),
    })
    const safe = JSON.stringify(
      publicError(
        csError('CS_INTERNAL', 'SQL secret-value', {
          pgCode: '23505',
          nested: { password: 'secret-value' },
        }),
      ),
    )
    expect(safe).not.toMatch(/SQL|secret-value|23505|nested|stack/u)
  })
  it('counts streamed bytes instead of trusting Content-Length', async () => {
    const handler = vi.fn(async () => Response.json({ ok: true }))
    const request = new Request('http://localhost/api/example', {
      method: 'POST',
      body: 'x'.repeat(33),
    })
    const response = await routeBoundary(handler, { maxBytes: 32 })(request)
    expect(response.status).toBe(400)
    expect((await response.json()).error.code).toBe('CS_VALIDATION')
    expect(handler).not.toHaveBeenCalled()
  })
  it('rejects malformed ids before querying a resource', async () => {
    const handler = vi.fn(
      async (_request: Request, _context: { params: Promise<{ id: string }> }) =>
        Response.json({ ok: true }),
    )
    const protectedHandler = routeBoundary(handler, { paramPrefix: 'ord' })
    const response = await protectedHandler(new Request('http://localhost/api/orders/x'), {
      params: Promise.resolve({ id: '../../users' }),
    })
    expect(response.status).toBe(400)
    expect((await response.json()).error.code).toBe('CS_VALIDATION')
    expect(handler).not.toHaveBeenCalled()
  })
})
