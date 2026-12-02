/**
 * S-10 — `/agent`. Spec §9, WP-17b (minimal), D-060 for the account.
 *
 * Signed-in buyers see their own chat and wallet prerequisite state. Anonymous visitors go to
 * buyer sign-in; other personas receive 403. The browser holds and uses the device signing key.
 */
import type { Metadata } from 'next'
import { forbidden, redirect } from 'next/navigation'
import { listWalletsForUser } from '@countersign/db'

import { BUYER_PERSONA, currentUser } from '@/lib/auth'
import { pickActiveWallet } from '@/lib/active-wallet'
import { safeNextPath } from '@/lib/next-path'

import { AgentChat } from './agent-chat'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Agent chat',
  description:
    'Ask the shopping agent to buy something and watch the merchant-side Gate hold your signed limits.',
}

export default async function AgentPage() {
  const user = await currentUser()
  if (!user.ok) {
    // A misconfigured signing secret is a deployment fault, not a login problem; sending the buyer to a form
    // they cannot succeed at would be the wrong answer.
    throw new Error(`the session could not be read: ${user.error.code} ${user.error.message}`)
  }
  if (user.value === undefined)
    redirect(`/buyer-login?next=${encodeURIComponent(safeNextPath('/agent', '/agent'))}`)
  if (user.value.persona !== BUYER_PERSONA) forbidden()

  const buyer = user.value

  const wallets = await listWalletsForUser(buyer.id)
  if (!wallets.ok) throw new Error(`Wallet lookup failed: ${wallets.error.code}`)
  const hasWallet = pickActiveWallet(wallets.value) !== undefined
  return (
    <AgentChat
      displayName={buyer.displayName}
      email={buyer.email}
      userId={buyer.id}
      hasWallet={hasWallet}
    />
  )
}
