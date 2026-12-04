import { requestOrigin } from '@/lib/same-origin'
import { routeBoundary } from '@/lib/route-boundary'
import { NextResponse } from 'next/server'
import { walletNext, walletReturnPath } from '@/lib/wallet-next'

async function handleGET(request: Request) {
  const base = requestOrigin(request)
  const next = walletNext(new URL(request.url).searchParams.get('next') ?? undefined)
  const response = NextResponse.redirect(
    new URL(walletReturnPath(next, ['cancelled', '1']), base),
    303,
  )
  response.cookies.set('cs_vault_setup', '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/api/wallet/vault',
    maxAge: 0,
  })
  return response
}

export const GET = routeBoundary(handleGET, {})
