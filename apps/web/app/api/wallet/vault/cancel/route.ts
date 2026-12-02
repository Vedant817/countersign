import { NextResponse } from 'next/server'
import { walletNext, walletReturnPath } from '@/lib/wallet-next'

export async function GET(request: Request) {
  const base = new URL(request.url).origin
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
