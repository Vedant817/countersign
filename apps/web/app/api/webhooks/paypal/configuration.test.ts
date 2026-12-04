import { afterEach, expect, it, vi } from 'vitest'

const ingest = vi.hoisted(() => vi.fn())
vi.mock('@countersign/webhooks', async (original) => ({
  ...(await original<typeof import('@countersign/webhooks')>()),
  handleWebhook: ingest,
}))
import { POST } from './route'

afterEach(() => vi.unstubAllEnvs())
it.each(['', '   '])(
  'fails closed before ingesting a webhook when the verification id is absent',
  async (id) => {
    vi.stubEnv('PAYPAL_WEBHOOK_ID', id)
    const response = await POST(
      new Request('http://localhost/api/webhooks/paypal', { method: 'POST', body: '{}' }),
    )
    expect(response.status).toBe(503)
    expect((await response.json()).error.code).toBe('CS_INTERNAL')
    expect(ingest).not.toHaveBeenCalled()
  },
)
