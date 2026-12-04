import { requestOrigin } from '@/lib/same-origin'
import { httpErrorStatus } from '@/lib/route-boundary'
import { routeBoundary } from '@/lib/route-boundary'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { invalidRequest } from '@/lib/route-boundary'

import { requireBuyer } from '@/lib/auth'
import { paypalClient } from '@/lib/paypal-client'
import { startVault } from '@/lib/wallet-vault'
import { walletNext } from '@/lib/wallet-next'
import { createVaultState, VAULT_STATE_TTL_SECONDS } from '@/lib/vault-state'
import { publicError } from '@/lib/route-boundary'

async function handlePOST(request: Request) {
  const buyer = await requireBuyer()
  if (!buyer.ok) {
    return NextResponse.json(publicError(buyer.error), { status: httpErrorStatus(buyer.error) })
  }

  const client = paypalClient()
  if (!client.ok) {
    return NextResponse.json(publicError(client.error), { status: 503 })
  }

  const base = requestOrigin(request)
  const form = await request.formData().catch(() => null)
  if (
    request.body !== null &&
    (form === null ||
      !z.strictObject({ next: z.string().max(512).optional() }).safeParse(Object.fromEntries(form))
        .success ||
      [...form.keys()].length !== new Set(form.keys()).size)
  ) {
    return invalidRequest('The wallet form is invalid.')
  }
  const rawNext = form?.get('next')
  const next = walletNext(typeof rawNext === 'string' ? rawNext : undefined)
  const query = next === '/wallet' ? '' : `?next=${encodeURIComponent(next)}`
  const r = await startVault(
    {
      userId: buyer.value.id,
      returnUrl: `${base}/api/wallet/vault/return${query}`,
      cancelUrl: `${base}/api/wallet/vault/cancel${query}`,
    },
    {
      createSetupToken: (b) => client.value.createSetupToken(b),
    },
  )

  if (!r.ok) {
    return NextResponse.json(publicError(r.error), { status: r.error.retryable ? 503 : 502 })
  }

  const state = createVaultState(buyer.value.id, r.value.setupTokenId)
  if (!state.ok) return NextResponse.json(publicError(state.error), { status: 502 })
  const response = NextResponse.redirect(r.value.approveUrl, 303)
  response.cookies.set('cs_vault_setup', state.value, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/api/wallet/vault',
    maxAge: VAULT_STATE_TTL_SECONDS,
  })
  return response
}

export const POST = routeBoundary(handlePOST, {})
