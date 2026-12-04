import 'server-only'

/**
 * `submit_checkout` and `get_order_status`, composed — the call sites `packages/gate` needs to be a
 * control rather than a library.
 *
 * ## What this file is
 *
 * It runs the twelve-check Gate for one merchant MCP submission and **persists the decision**. That is
 * all it does, and the two halves are both load-bearing:
 *
 *  - Running the Gate is what makes `submit_checkout` a purchase endpoint rather than a stub. The route
 *    used to answer `CS_INTERNAL` for every call (D-048: "persisted merchant payment runtime is
 *    unavailable"), which meant the agent had nothing to demonstrate and I-1 was unenforced on the
 *    reachable endpoint.
 *  - Persisting is what makes the answer *auditable*. `orchestratorStoreFromRepos().decide` writes
 *    `gate_decisions` and links it to the attempt in one transaction; a BLOCK that is not recorded is a
 *    refusal nobody can review afterwards. That writer already existed with no caller — this is the caller.
 *
 * ## What happens after an ALLOW
 *
 * **It creates the real PayPal order path.** When the Gate allows a purchase, `submitCheckout` creates
 * the PayPal order through `packages/orders` (`createOrderFromDecision`) using the vaulted buyer wallet
 * and the production order runtime. If the order cannot be created (for instance, when PayPal credentials
 * are unconfigured or PayPal is unreachable), the response records this honestly with `order_pending: true`
 * and an explanatory note; a failed order never turns an ALLOW into a BLOCK, keeping permission and
 * payment execution distinct.
 *
 * ## Why the composition lives here and not in `packages/gate`
 *
 * Same reason as `gate-runtime.ts`: the Gate must not import a database driver, a vi client or an order
 * store (`packages/gate`'s ESLint rules ban the model; the dependency direction bans the rest). This file
 * is the app's composition root, and it is the *only* place a submission turns into a decision.
 */
import {
  csError,
  newId,
  systemClock,
  type AgentId,
  type AttemptId,
  type CheckoutId,
  type CsError,
  type MandateId,
  type OrderId,
  type Result,
} from '@countersign/core'
import * as repository from '@countersign/db'
import type { OrderRow } from '@countersign/db'
import { evaluate, type GateCheck, type GateDecision } from '@countersign/gate'
import { orchestratorStoreFromRepos } from '@countersign/orchestrator'
import { createOrderFromDecision } from '@countersign/orders'

import { gateRuntime } from './gate-runtime'
import { ordersRuntime } from './orders-runtime'
import { paypalClient } from './paypal-client'
import { securityEvent } from './security-audit'

export type PlaceOrder = (d: GateDecision) => Promise<Result<OrderRow, CsError>>

export const placeOrderWithPayPal: PlaceOrder = async (d) => {
  const pp = paypalClient()
  if (!pp.ok) return pp
  const result = await createOrderFromDecision(d, ordersRuntime(pp.value))
  await securityEvent(
    'order.create',
    result.ok ? result.value.id : d.id,
    result.ok ? 'SUCCESS' : 'FAILURE',
  )
  return result
}

export async function orderForAllow(
  decision: GateDecision,
  place: PlaceOrder,
): Promise<{
  orderId: string | null
  paypalOrderId: string | null
  orderStatus: string | null
  note: string
}> {
  try {
    const placed = await place(decision)
    if (placed.ok) {
      const row = placed.value
      return {
        orderId: row.id,
        paypalOrderId: row.paypal_order_id,
        orderStatus: row.status,
        note: `PayPal order ${row.paypal_order_id} was created from decision ${decision.id} (status ${row.status}).`,
      }
    }
    const error = placed.error
    return {
      orderId: null,
      paypalOrderId: null,
      orderStatus: null,
      note: `A PayPal order was not created: ${error.userMessage ?? 'The payment service is unavailable. Please try again.'}`,
    }
  } catch {
    return {
      orderId: null,
      paypalOrderId: null,
      orderStatus: null,
      note: 'A PayPal order was not created: The payment service is unavailable. Please try again.',
    }
  }
}

/** What the merchant MCP's `submit_checkout` answers. Mirrors §8.9 plus two honesty fields. */
export interface CheckoutSubmission {
  readonly status: 'ALLOWED' | 'BLOCKED' | 'REVIEW'
  readonly decision_id: string | null
  readonly reasons: readonly {
    readonly code: string
    readonly message: string
    readonly userMessage: string
  }[]
  readonly checks: readonly GateCheck[]
  /** Null unless a real order was created for the ALLOW (our order row id, `ord_...`). */
  readonly order_id: string | null
  readonly paypal_order_id: string | null
  readonly order_status: string | null
  /** `true` when the Gate allowed the purchase and **no** PayPal order exists — the order path did not run. */
  readonly order_pending: boolean
  /** A sentence for a human, naming what happens next. Never a substitute for `status`. */
  readonly message: string
  readonly amount_minor: string | null
  readonly currency: string | null
  readonly payee: string | null
  readonly attempt_id: string
  /** UTC epoch seconds (spec §0 rule 10). */
  readonly decided_at_epoch_sec: number
}

export interface CheckoutSubmissionInput {
  readonly checkoutId: string
  readonly mandateId: string
  readonly agentId: string
  readonly l3a: string
  readonly l3b: string
}

/**
 * Evaluate one submission and record the decision.
 *
 * Returns `Result` rather than throwing (AGENTS.md rule 3): a missing `GATE_SIGNING_KEY` is a
 * configuration answer, not a stack trace, and the caller is an MCP tool handler that has to put
 * *something* on the wire.
 */
export async function submitCheckout(
  input: CheckoutSubmissionInput,
  place: PlaceOrder = placeOrderWithPayPal,
): Promise<Result<CheckoutSubmission, CsError>> {
  const runtime = await gateRuntime()
  if (!runtime.ok) return runtime

  // The merchant's own price lock is the display source for the amount. The Gate re-reads the same row for
  // check 6, so a disagreement is caught there rather than papered over here.
  const session = await repository.requireCheckoutSession(input.checkoutId as CheckoutId)
  if (!session.ok) return session

  // A fresh attempt id per submission. Replay is caught by the Gate itself (check 7, on the L3 `jti`), not
  // here: an id generated by the caller must never be what prevents a double charge, because a retry
  // generates a new one.
  const attemptId = newId('att') as AttemptId

  const decided = await evaluate(
    {
      attemptId,
      mandateId: input.mandateId as MandateId,
      checkoutId: input.checkoutId as CheckoutId,
      agentId: input.agentId as AgentId,
      l3a: input.l3a,
      l3b: input.l3b,
    },
    runtime.value,
  )
  if (!decided.ok) return decided

  const decision: GateDecision = decided.value
  const decidedAt = systemClock.nowSec()

  const recorded = await orchestratorStoreFromRepos().decide({
    decision,
    attemptId,
    at: new Date(decidedAt * 1000),
  })
  if (!recorded.ok) return recorded

  /**
   * The real money path: on an `ALLOW`, create the PayPal order via packages/orders
   * (`createOrderFromDecision`). When the order cannot be created (credentials unset,
   * PayPal down), the answer stays the honest permission-only shape; a failed side effect
   * must not turn an ALLOW into a BLOCK.
   */
  let placed: {
    orderId: string | null
    paypalOrderId: string | null
    orderStatus: string | null
    note: string
  } | null = null

  if (decision.decision === 'ALLOW') {
    placed = await orderForAllow(decision, place)
  }

  const orderId = placed?.orderId ?? null
  const paypalOrderId = placed?.paypalOrderId ?? null
  const orderStatus = placed?.orderStatus ?? null

  return {
    ok: true,
    value: {
      status: wireStatus(decision.decision),
      decision_id: decision.id,
      reasons: decision.reasons.map((reason) => ({
        code: reason.code,
        message: reason.message,
        userMessage: reason.userMessage,
      })),
      checks: decision.checks,
      order_id: orderId,
      paypal_order_id: paypalOrderId,
      order_status: orderStatus,
      order_pending: decision.decision === 'ALLOW' && orderId === null,
      message: placed !== null ? placed.note : messageFor(decision, ''),
      amount_minor: session.value.total_minor.toString(),
      currency: session.value.currency,
      payee: session.value.merchant_id,
      attempt_id: attemptId,
      decided_at_epoch_sec: decidedAt,
    },
  }
}

/**
 * The Gate's vocabulary, on §8.9's wire.
 *
 * The Gate says `ALLOW`/`BLOCK`; §8.9's `submit_checkout` contract says `ALLOWED`/`BLOCKED`. Translating
 * in one place makes the difference a decision rather than a coincidence — and the alternative, renaming
 * one side to match the other, would either change a signed decision record or change a published wire
 * contract, both of which are worse than one `switch`.
 */
function wireStatus(outcome: GateDecision['decision']): 'ALLOWED' | 'BLOCKED' | 'REVIEW' {
  if (outcome === 'ALLOW') return 'ALLOWED'
  if (outcome === 'BLOCK') return 'BLOCKED'
  return 'REVIEW'
}

/* ------------------------------------------------------------------------------------------ */
/* get_order_status                                                                               */
/* ------------------------------------------------------------------------------------------ */

export interface OrderStatusView {
  readonly order_id: string
  readonly status: string
  readonly paypal_order_id: string
  readonly amount_minor: string
  readonly currency: string
  readonly intent: string
  readonly created_at: string
}

/**
 * Read one order from the merchant's own table.
 *
 * Deliberately a database read and **not** a PayPal call: the merchant's record is what the merchant
 * decided and recorded, and a route that re-fetched from PayPal could report a state the reconciler has
 * not yet written — two answers for one order, which is the drift `wh.process` exists to prevent (§8.12).
 */
export async function readOrderStatus(
  orderId: string,
  agentId: string,
): Promise<Result<OrderStatusView, CsError>> {
  const found = await repository.findOrderById(orderId as OrderId)
  if (!found.ok) return found
  const row = found.value
  if (row === undefined) {
    return { ok: false, error: csError('CS_NOT_FOUND', `No order ${orderId}.`) }
  }
  const attempt = await repository.findAttemptById(row.attempt_id as AttemptId)
  if (!attempt.ok) return attempt
  const agent = await repository.findAgentById(agentId as AgentId)
  if (!agent.ok) return agent
  const mandate = attempt.value
    ? await repository.findMandateById(attempt.value.mandate_id as MandateId)
    : null
  if (mandate !== null && !mandate.ok) return mandate
  if (
    !agent.value ||
    agent.value.status !== 'ACTIVE' ||
    !mandate?.ok ||
    mandate.value?.user_id !== agent.value.user_id
  ) {
    return { ok: false, error: csError('CS_NOT_FOUND', 'The order was not found.') }
  }
  return {
    ok: true,
    value: {
      order_id: row.id,
      status: row.status,
      paypal_order_id: row.paypal_order_id,
      amount_minor: row.amount_minor.toString(),
      currency: row.currency,
      intent: row.intent,
      created_at: row.created_at.toISOString(),
    },
  }
}

/**
 * The sentence a buyer reads when the Gate answers.
 *
 * A `BLOCK` always names the Gate's own `userMessage` — the registry's wording, not a paraphrase — so the
 * UI cannot drift from the reason the Gate recorded. An `ALLOW` is described as what it is: a permission
 * with no order behind it when the order path did not run — the caller appends the order note when an
 * order *was* created, so this sentence is only ever the fallback.
 */
function messageFor(decision: GateDecision, orderNote: string): string {
  if (decision.decision === 'BLOCK' || decision.decision === 'REVIEW') {
    const first = decision.reasons[0]
    return first === undefined
      ? 'The purchase was refused before payment.'
      : `${first.userMessage} Nothing was charged.`
  }
  const base = `Your mandate allowed this purchase. The permission is recorded as ${decision.id}.`
  return orderNote === '' ? base : `${base} ${orderNote}`
}
