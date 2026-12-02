/** Real sandbox-only $1 capture using the buyer's saved DB wallet; never logs token bytes. */
import { desc, eq } from 'drizzle-orm'

import { systemClock } from '@countersign/core'
import { BUYER, closeDb, db, findUserByEmail, paypalWallets } from '@countersign/db'
import { PayPalClient, captureSchema } from '@countersign/paypal'

async function main(): Promise<void> {
  if (process.env['PAYPAL_ENV'] !== 'sandbox') throw new Error('Requires PAYPAL_ENV=sandbox')
  const buyer = await findUserByEmail(process.env['BUYER_EMAIL'] ?? BUYER.email)
  if (!buyer.ok || !buyer.value) throw new Error('Buyer not found')
  const rows = await db()
    .select()
    .from(paypalWallets)
    .where(eq(paypalWallets.user_id, buyer.value.id))
    .orderBy(desc(paypalWallets.created_at))
  const wallet = rows.find(
    (row) =>
      row.status === 'ACTIVE' &&
      row.payment_token_id.length > 0 &&
      !/^(SEED_PLACEHOLDER|DEMO-|E2E-FIXTURE-)/.test(row.payment_token_id),
  )
  console.info(`buyer_uses_seed_id=${buyer.value.id === BUYER.id}`)
  console.info(`buyer_wallet_rows=${rows.length}`)
  console.info(`active_non_placeholder_wallet_present=${wallet !== undefined}`)
  if (!wallet) throw new Error('No saved active PayPal wallet')
  console.info(`wallet_id=${wallet.id} wallet_status=${wallet.status}`)
  const client = new PayPalClient({
    baseUrl: process.env['PAYPAL_API_BASE'] ?? 'https://api-m.sandbox.paypal.com',
    clientId: process.env['PAYPAL_CLIENT_ID'] ?? '',
    clientSecret: process.env['PAYPAL_CLIENT_SECRET'] ?? '',
    clock: systemClock,
    maxRetries: 1,
  })
  // Fixed per wallet: rerunning this smoke probe must not create a second charge.
  const created = await client.createOrder(
    {
      intent: 'CAPTURE',
      purchase_units: [
        {
          reference_id: 'default',
          invoice_id: `sandbox-wallet-smoke-${wallet.id}`,
          description: 'Countersign saved-wallet sandbox verification',
          amount: { currency_code: 'USD', value: '1.00' },
        },
      ],
      payment_source: { paypal: { vault_id: wallet.payment_token_id } },
    },
    { requestId: `cs:${wallet.id}:create`, prefer: 'return=representation' },
  )
  if (!created.ok) throw new Error(`createOrder failed: ${created.error.code}`)
  console.info(`paypal_order_id=${created.value.id} create_status=${created.value.status}`)
  const fetched = await client.getOrder(created.value.id)
  if (!fetched.ok) throw new Error(`getOrder failed: ${fetched.error.code}`)
  const captures = (
    fetched.value.purchase_units?.flatMap((unit) => unit.payments?.captures ?? []) ?? []
  ).map((capture) => captureSchema.parse(capture))
  console.info(`paypal_order_status=${fetched.value.status}`)
  for (const capture of captures) {
    console.info(
      `paypal_capture_id=${capture.id} status=${capture.status} amount=${capture.amount?.value} currency=${capture.amount?.currency_code}`,
    )
  }
  if (
    fetched.value.id !== created.value.id ||
    fetched.value.status !== 'COMPLETED' ||
    captures.length !== 1 ||
    captures[0]?.status !== 'COMPLETED' ||
    captures[0]?.amount?.value !== '1.00' ||
    captures[0]?.amount?.currency_code !== 'USD'
  )
    throw new Error('PayPal read-back did not prove the expected completed USD 1.00 capture')
}

void main()
  .catch(() => {
    // A database exception can include query parameters. Never print arbitrary exception text.
    console.error('Sandbox saved-wallet probe failed; no request or response bodies logged.')
    process.exitCode = 1
  })
  .finally(closeDb)
