import { describe, expect, it } from 'vitest'
import * as route0 from '@/app/api/agent/mandate/finalize/route'
import * as route1 from '@/app/api/agent/mandate/prepare/route'
import * as route2 from '@/app/api/agent/run/route'
import * as route3 from '@/app/api/auth/buyer-login/route'
import * as route4 from '@/app/api/auth/login/route'
import * as route5 from '@/app/api/auth/logout/route'
import * as route6 from '@/app/api/auth/merchant-signup/route'
import * as route7 from '@/app/api/auth/signup/route'
import * as route8 from '@/app/api/disputes/demo/pdf/route'
import * as route9 from '@/app/api/disputes/[id]/decision/route'
import * as route10 from '@/app/api/gate/evaluate/route'
import * as route11 from '@/app/api/intent/compile/route'
import * as route12 from '@/app/api/mcp/[transport]/route'
import * as route13 from '@/app/api/merchant/paypal-merchant-id/route'
import * as route14 from '@/app/api/orders/[id]/capture/route'
import * as route15 from '@/app/api/orders/[id]/refund/route'
import * as route16 from '@/app/api/orders/[id]/void/route'
import * as route17 from '@/app/api/wallet/vault/cancel/route'
import * as route18 from '@/app/api/wallet/vault/return/route'
import * as route19 from '@/app/api/wallet/vault/start/route'
import * as route20 from '@/app/api/webauthn/options/route'
import * as route21 from '@/app/api/webauthn/register/route'
import * as route22 from '@/app/api/webhooks/paypal/route'
import * as checkout from '@/app/shop/checkout/route'
import * as labPrepare from '@/app/lab/device-sign/prepare/route'
import * as labFinalize from '@/app/lab/device-sign/finalize/route'
import * as status from '@/app/status/route'
import * as download from '@/app/v/[packetId]/download/route'
import * as verify from '@/app/v/[packetId]/verify-now/route'
const routes = [
  ['app/shop/checkout/route.ts POST', checkout.POST, 'POST'] as const,
  ['app/lab/device-sign/prepare/route.ts POST', labPrepare.POST, 'POST'] as const,
  ['app/lab/device-sign/finalize/route.ts POST', labFinalize.POST, 'POST'] as const,
  ['app/status/route.ts GET', status.GET, 'GET'] as const,
  ['app/v/[packetId]/download/route.ts GET', download.GET, 'GET'] as const,
  ['app/v/[packetId]/verify-now/route.ts GET', verify.GET, 'GET'] as const,
  ['app/api/agent/mandate/finalize/route.ts POST', route0.POST, 'POST'] as const,
  ['app/api/agent/mandate/prepare/route.ts POST', route1.POST, 'POST'] as const,
  ['app/api/agent/run/route.ts POST', route2.POST, 'POST'] as const,
  ['app/api/auth/buyer-login/route.ts POST', route3.POST, 'POST'] as const,
  ['app/api/auth/login/route.ts POST', route4.POST, 'POST'] as const,
  ['app/api/auth/logout/route.ts POST', route5.POST, 'POST'] as const,
  ['app/api/auth/merchant-signup/route.ts POST', route6.POST, 'POST'] as const,
  ['app/api/auth/signup/route.ts POST', route7.POST, 'POST'] as const,
  ['app/api/disputes/demo/pdf/route.ts GET', route8.GET, 'GET'] as const,
  ['app/api/disputes/[id]/decision/route.ts POST', route9.POST, 'POST'] as const,
  ['app/api/gate/evaluate/route.ts POST', route10.POST, 'POST'] as const,
  ['app/api/intent/compile/route.ts POST', route11.POST, 'POST'] as const,
  ['app/api/mcp/[transport]/route.ts GET', route12.GET, 'GET'] as const,
  ['app/api/mcp/[transport]/route.ts POST', route12.POST, 'POST'] as const,
  ['app/api/merchant/paypal-merchant-id/route.ts POST', route13.POST, 'POST'] as const,
  ['app/api/orders/[id]/capture/route.ts POST', route14.POST, 'POST'] as const,
  ['app/api/orders/[id]/refund/route.ts POST', route15.POST, 'POST'] as const,
  ['app/api/orders/[id]/void/route.ts POST', route16.POST, 'POST'] as const,
  ['app/api/wallet/vault/cancel/route.ts GET', route17.GET, 'GET'] as const,
  ['app/api/wallet/vault/return/route.ts GET', route18.GET, 'GET'] as const,
  ['app/api/wallet/vault/start/route.ts POST', route19.POST, 'POST'] as const,
  ['app/api/webauthn/options/route.ts POST', route20.POST, 'POST'] as const,
  ['app/api/webauthn/register/route.ts POST', route21.POST, 'POST'] as const,
  ['app/api/webhooks/paypal/route.ts POST', route22.POST, 'POST'] as const,
]
describe('every API route boundary', () => {
  it.each(routes)(
    '%s rejects unknown query input with a typed error',
    async (_name, handle, method) => {
      const response = await (handle as (r: Request) => Promise<Response>)(
        new Request('http://localhost/api/test?unexpected=1', { method }),
      )
      expect(response.status).toBe(400)
      expect((await response.json()).error.code).toBe('CS_VALIDATION')
    },
  )
  it.each(routes.filter(([, , m]) => m === 'POST'))(
    '%s rejects an oversized chunked body before dependencies',
    async (_name, handle, method) => {
      const response = await (handle as (r: Request) => Promise<Response>)(
        new Request('http://localhost/api/test', { method, body: 'x'.repeat(1048577) }),
      )
      expect(response.status).toBe(400)
      expect((await response.json()).error.code).toBe('CS_VALIDATION')
    },
  )
})
