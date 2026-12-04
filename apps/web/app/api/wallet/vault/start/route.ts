import { routeBoundary } from '@/lib/route-boundary'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { invalidRequest } from '@/lib/route-boundary'

import { requireBuyer } from '@/lib/auth'
import { paypalClient } from '@/lib/paypal-client'
import { startVault } from '@/lib/wallet-vault'
import { walletNext } from '@/lib/wallet-next'

async function handlePOST(request: Request) {
  const buyer = await requireBuyer()
  if (!buyer.ok) {
    return NextResponse.json(
      {
        error: {
          code: buyer.error.code,
          message: buyer.error.userMessage ?? buyer.error.message,
        },
      },
      { status: buyer.error.code === 'CS_UNAUTHENTICATED' ? 401 : 403 },
    )
  }

  const client = paypalClient()
  if (!client.ok) {
    return NextResponse.json(
      {
        error: {
          code: client.error.code,
          message: client.error.userMessage ?? client.error.message,
        },
      },
      { status: 503 },
    )
  }

  const base = new URL(request.url).origin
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
    return NextResponse.json(
      {
        error: {
          code: r.error.code,
          message: r.error.userMessage ?? r.error.message,
        },
      },
      { status: r.error.retryable ? 503 : 502 },
    )
  }

  const response = NextResponse.redirect(r.value.approveUrl, 303)
  response.cookies.set('cs_vault_setup', r.value.setupTokenId, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/api/wallet/vault',
    maxAge: 1800,
  })
  return response
}

export const POST = routeBoundary(handlePOST, {})
