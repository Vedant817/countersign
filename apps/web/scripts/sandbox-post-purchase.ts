/**
 * Real sandbox money, using the production orders.refund implementation.
 * The earlier smoke capture has no signed checkout/DB order. Import ONLY its PayPal read-back into
 * an in-memory verification store; this is not merchant HTTP, DB, Gate, or ledger acceptance.
 * No PayPal transport override. The sanitized receipt prevents accidental repeat money movement.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { z } from 'zod'
import { eq } from 'drizzle-orm'

import { csError, err, money, systemClock, type Result, type CsError } from '@countersign/core'
import { closeDb, db, paypalWallets } from '@countersign/db'
import { defineOrderDeps, refund, voidRequestId } from '@countersign/orders'
import { PayPalClient, authorizationSchema, captureSchema, refundSchema } from '@countersign/paypal'
import { createInMemoryOrderWorld, nullNotifier } from '../../../packages/orders/src/deps'

const WALLET = 'wal_01M8TXTK834FN7MQZD0AXKH4Q3'
const CAPTURE = '1RW83813UF1873306'
const ORDER = '7SD64558JU674115U'
const receiptPath = resolve('docs/verification/sandbox-post-purchase.json')
const pendingPath = resolve(tmpdir(), 'countersign-post-purchase-pending.json')
const receiptSchema = z.object({
  refund: z
    .object({
      id: z.string().min(1),
      status: z.literal('COMPLETED'),
      captureId: z.literal(CAPTURE),
      amount: z.literal('0.50'),
      currency: z.literal('USD'),
      captureStatus: z.literal('PARTIALLY_REFUNDED'),
    })
    .optional(),
  void: z
    .object({
      orderId: z.string().min(1),
      authorizationId: z.string().min(1),
      status: z.literal('VOIDED'),
      amount: z.literal('1.00'),
      currency: z.literal('USD'),
    })
    .optional(),
})

function value<T>(result: Result<T, CsError>, step: string): T {
  if (!result.ok) {
    console.error(`${step}: ${result.error.code}`)
    throw new Error('Provider operation failed')
  }
  return result.value
}

async function main(): Promise<void> {
  if (process.env['PAYPAL_ENV'] !== 'sandbox') throw new Error('Requires sandbox')
  const client = new PayPalClient({
    baseUrl: process.env['PAYPAL_API_BASE'] ?? 'https://api-m.sandbox.paypal.com',
    clientId: process.env['PAYPAL_CLIENT_ID'] ?? '',
    clientSecret: process.env['PAYPAL_CLIENT_SECRET'] ?? '',
    clock: systemClock,
    maxRetries: 1,
  })
  const receipt = receiptSchema.parse(
    existsSync(receiptPath) ? JSON.parse(readFileSync(receiptPath, 'utf8')) : {},
  )
  const save = () =>
    writeFileSync(receiptPath, `${JSON.stringify(receiptSchema.parse(receipt), null, 2)}\n`)

  if (!receipt.refund) {
    if (existsSync(pendingPath)) throw new Error('Pending refund must be reconciled before retry')
    const order = value(await client.getOrder(ORDER), 'get order')
    const capture = captureSchema.parse(value(await client.getCapture(CAPTURE), 'get capture'))
    if (
      !order.purchase_units?.some((unit) =>
        unit.payments?.captures?.some((row) => row.id === CAPTURE),
      )
    )
      throw new Error('Capture not in expected order')
    if (
      capture.status !== 'COMPLETED' ||
      capture.amount?.value !== '1.00' ||
      capture.amount.currency_code !== 'USD'
    )
      throw new Error('Unexpected capture; refusing another refund without a receipt')
    const world = createInMemoryOrderWorld()
    // Remove all synthetic checkout provenance: this probe imports a payment, not a signed mandate.
    world.rows.attempts.clear()
    world.rows.mandates.clear()
    const at = new Date()
    value(
      await world.store.captures.insert({
        id: `cap_sandbox_${CAPTURE}`,
        order_id: `ord_sandbox_${ORDER}`,
        paypal_capture_id: CAPTURE,
        amount_minor: 100n,
        currency: 'USD',
        status: 'COMPLETED',
        final_capture: true,
        raw: {
          id: capture.id,
          status: capture.status,
          amount: { value: capture.amount.value, currency_code: capture.amount.currency_code },
        },
        created_at: at,
        updated_at: at,
      }),
      'import capture',
    )
    const forbiddenBudget = async () =>
      err(csError('CS_INTERNAL', 'Refund must never change authority'))
    const deps = defineOrderDeps({
      clock: systemClock,
      paypal: client,
      store: world.store,
      notify: nullNotifier,
      budget: { commit: forbiddenBudget, release: forbiddenBudget, reverse: forbiddenBudget },
    })
    // Persist intent before the money call. A crash/timeout must stop, never blindly refund again.
    writeFileSync(
      pendingPath,
      JSON.stringify({ captureId: CAPTURE, idempotencyKey: `sandbox-half-${CAPTURE}` }),
      { flag: 'wx' },
    )
    const refunded = value(
      await refund(
        CAPTURE,
        money(50n, 'USD'),
        'MERCHANT_REQUEST',
        { initiatedBy: 'MERCHANT', note: 'Authorized sandbox USD 0.50 verification' },
        deps,
        { idempotencyKey: `sandbox-half-${CAPTURE}` },
      ),
      'orders.refund',
    )
    // Record the handle immediately, even if a later read-back fails. Never blindly repeat a refund.
    writeFileSync(pendingPath, JSON.stringify({ paypalRefundId: refunded.refund.paypal_refund_id }))
    const read = refundSchema.parse(
      value(await client.getRefund(refunded.refund.paypal_refund_id), 'read refund'),
    )
    const after = captureSchema.parse(
      value(await client.getCapture(CAPTURE), 'read refunded capture'),
    )
    if (
      read.status !== 'COMPLETED' ||
      read.amount?.value !== '0.50' ||
      read.amount.currency_code !== 'USD' ||
      after.status !== 'PARTIALLY_REFUNDED'
    )
      throw new Error('Refund read-back mismatch; inspect pending receipt')
    receipt.refund = {
      id: read.id,
      status: 'COMPLETED',
      captureId: CAPTURE,
      amount: '0.50',
      currency: 'USD',
      captureStatus: 'PARTIALLY_REFUNDED',
    }
    save()
  }
  const refundRead = refundSchema.parse(
    value(await client.getRefund(receipt.refund.id), 'verify existing refund'),
  )
  const captureRead = captureSchema.parse(value(await client.getCapture(CAPTURE), 'verify capture'))
  if (
    refundRead.status !== 'COMPLETED' ||
    refundRead.amount?.value !== '0.50' ||
    refundRead.amount.currency_code !== 'USD' ||
    captureRead.status !== 'PARTIALLY_REFUNDED'
  )
    throw new Error('Saved refund no longer agrees')
  console.info(
    `refund_id=${refundRead.id} status=${refundRead.status} amount=USD 0.50 capture_id=${CAPTURE} capture_status=${captureRead.status}`,
  )

  if (!receipt.void) {
    const [wallet] = await db().select().from(paypalWallets).where(eq(paypalWallets.id, WALLET))
    if (
      !wallet ||
      wallet.status !== 'ACTIVE' ||
      /^(SEED_PLACEHOLDER|DEMO-|E2E-FIXTURE-)/.test(wallet.payment_token_id)
    )
      throw new Error('Real active wallet required')
    const created = value(
      await client.createOrder(
        {
          intent: 'AUTHORIZE',
          purchase_units: [
            {
              reference_id: 'default',
              invoice_id: `sandbox-void-${WALLET}`,
              amount: { currency_code: 'USD', value: '1.00' },
            },
          ],
          payment_source: { paypal: { vault_id: wallet.payment_token_id } },
        },
        { requestId: `cs:${WALLET}:void-create`, prefer: 'return=representation' },
      ),
      'create authorize order',
    )
    let order = value(await client.getOrder(created.id), 'read authorize order')
    let auths = order.purchase_units?.flatMap((unit) => unit.payments?.authorizations ?? []) ?? []
    if (auths.length === 0) {
      value(
        await client.authorizeOrder(created.id, { requestId: `cs:${WALLET}:void-authorize` }),
        'authorize order',
      )
      order = value(await client.getOrder(created.id), 'read authorized order')
      auths = order.purchase_units?.flatMap((unit) => unit.payments?.authorizations ?? []) ?? []
    }
    if (
      auths.length !== 1 ||
      order.purchase_units?.some((unit) => (unit.payments?.captures?.length ?? 0) > 0)
    )
      throw new Error('Expected exactly one uncaptured authorization')
    const auth = authorizationSchema.parse(auths[0])
    console.info(
      `authorize_order_id=${created.id} authorization_id=${auth.id} status=${auth.status}`,
    )
    if (
      auth.amount?.value !== '1.00' ||
      auth.amount.currency_code !== 'USD' ||
      !['CREATED', 'VOIDED'].includes(auth.status)
    )
      throw new Error('Unexpected authorization')
    if (auth.status !== 'VOIDED')
      value(
        await client.voidAuthorization(auth.id, { requestId: voidRequestId(auth.id) }),
        'void authorization',
      )
    const read = authorizationSchema.parse(
      value(await client.getAuthorization(auth.id), 'read void'),
    )
    if (
      read.status !== 'VOIDED' ||
      read.amount?.value !== '1.00' ||
      read.amount.currency_code !== 'USD'
    )
      throw new Error('Void read-back mismatch')
    receipt.void = {
      orderId: created.id,
      authorizationId: auth.id,
      status: 'VOIDED',
      amount: '1.00',
      currency: 'USD',
    }
    save()
  }
  const voidRead = authorizationSchema.parse(
    value(await client.getAuthorization(receipt.void.authorizationId), 'verify existing void'),
  )
  if (
    voidRead.status !== 'VOIDED' ||
    voidRead.amount?.value !== '1.00' ||
    voidRead.amount.currency_code !== 'USD'
  )
    throw new Error('Saved void no longer agrees')
  console.info(
    `void_order_id=${receipt.void.orderId} authorization_id=${voidRead.id} status=${voidRead.status} amount=USD 1.00`,
  )
}

void main()
  .catch(() => {
    // Database exceptions can contain connection/query parameters. Never print arbitrary errors.
    console.error(
      'Sandbox post-purchase verification failed; reconcile the receipt before retrying.',
    )
    process.exitCode = 1
  })
  .finally(closeDb)
