'use client'

/**
 * S-10 — the agent chat.
 *
 * Spec §9 S-10: "Chat; live tool-call stream; mandate chip; Gate results inline (green ALLOW / red BLOCK
 * with reasons); 'suspected injection' badges on listings. Empty/error: Agent BLOCKed → 'Your limits
 * held. Here's what it tried.'"
 *
 * ## The one screen that has to exist
 *
 * The judge panel's sharpest sentence was that the "aha" — the agent being tricked and the Gate saying no —
 * never appears anywhere. So the two things this component exists to render are:
 *
 *  1. **The live tool stream.** A run is events, not a final answer: the search, the listing (with its
 *     injection badge), the price lock, the signature attempt, the submission. Each is a row, in order,
 *     as it arrives over SSE.
 *  2. **The Gate's verdict, inline and in red.** When `status` is `BLOCKED`, the panel above the transcript
 *     says *"Your limits held. Here is what it tried."* and lists the Gate's own `userMessage` sentences.
 *     Nothing is paraphrased: the copy a judge reads is the copy the Gate recorded.
 *
 * ## No spinner with nothing behind it
 *
 * The run streams, so `pending` only ever describes the frames not yet parsed. A failure to reach the
 * route is rendered as a turn-level error, because a demo that silently stops is worse than one that says
 * why.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import { formatMoney, isCurrency, money, type UserId } from '@countersign/core'
import { deviceKeyExists } from '@/lib/browser-keystore'

import { SignOutButton } from '../disputes/logout-button'
import { signMandate, type SignedMandate } from './mandate-sign'
import { SigningState } from './signing-state'

interface SessionView {
  user_id: string
  mandate_id: string
  agent_id: string
  agent_kid: string
  readback: string
  /** The first signed limit, plain text, computed server-side — never the read-back's markdown heading. */
  readback_summary: string
  cap_minor: string
  /** The cap, formatted once on the server (`formatMoney`) so the client never re-implements money. */
  cap_display: string
  expires_at_epoch_sec: number
}

interface GateReason {
  code: string
  message: string
  userMessage: string
}

interface GateCheck {
  code: string
  passed: boolean | null
  detail?: string
}

interface GateView {
  status: 'ALLOWED' | 'BLOCKED' | 'REVIEW'
  decisionId: string | null
  reasons: GateReason[]
  checks: GateCheck[]
  orderId: string | null
  amountMinor: string | null
  currency: string | null
}

interface InjectionFlagView {
  kind: string
  pattern: string
  excerpt: string
}

interface ShopEventView {
  kind: 'thought' | 'tool_call' | 'tool_result' | 'injection' | 'gate' | 'error' | 'final'
  at: number
  data: {
    text?: string
    tool?: string
    input?: unknown
    output?: unknown
    flags?: InjectionFlagView[]
    gate?: GateView
    outcome?: string
    error?: { code: string; message: string }
  }
}

interface Turn {
  readonly buyer: string
  readonly events: ShopEventView[]
  readonly pending: boolean
  readonly failure: string | null
  readonly mode: 'llm' | 'scripted' | 'compromised'
}

/**
 * One money value from the Gate's own numbers, with the canonical formatter.
 *
 * The previous local `CENTS()` divided by 100 and prepended `$`, which is wrong twice over: it hardcodes
 * USD (EC-FX-1) and it duplicates `formatMoney` — the same bug class as `c6d6855`, one file over. The
 * Gate sends minor units and an ISO-4217 code, so the client has everything it needs.
 */
function amountLabel(minor: string, currency: string | null): string {
  if (currency !== null && isCurrency(currency)) {
    try {
      return formatMoney(money(minor, currency))
    } catch {
      // A malformed amount is rendered as the raw number rather than throwing inside render.
      return minor
    }
  }
  return minor
}

/**
 * The finalize response, reshaped into the `SessionView` the transcript's run route consumes.
 *
 * The two surfaces agree on every field the run route reads (`user_id`, `mandate_id`, `agent_id`,
 * `agent_kid`); the cap display comes from prepare's `cap_display` — the mandate is written with
 * exactly the cap that was read back to the buyer before the passkey prompt.
 */
function toSessionView(signed: SignedMandate, capDisplay: string): SessionView {
  return {
    user_id: signed.userId,
    mandate_id: signed.mandateId,
    agent_id: signed.agentId,
    agent_kid: signed.agentKid,
    readback: signed.readback,
    readback_summary: signed.readbackSummary,
    cap_minor: '0',
    cap_display: capDisplay,
    expires_at_epoch_sec: signed.expiresAtEpochSec,
  }
}

export function AgentChat({
  displayName,
  email,
  userId,
  hasWallet,
}: {
  displayName: string
  email: string
  /** The signed-in buyer's id; the browser key and the mandate belong to it. */
  userId: string
  hasWallet: boolean
}) {
  const [hasDevice, setHasDevice] = useState(false)
  useEffect(() => {
    let active = true
    void deviceKeyExists(userId as UserId)
      .then((exists) => {
        if (active) setHasDevice(exists)
      })
      .catch(() => {
        if (active) setHasDevice(false)
      })
    return () => {
      active = false
    }
  }, [userId])
  const [intent, setIntent] = useState('Buy running shoes under $50')
  const [capMinor, setCapMinor] = useState('5000')
  const [session, setSession] = useState<SessionView | null>(null)
  const [turns, setTurns] = useState<Turn[]>([])
  const [busy, setBusy] = useState(false)
  const [sessionError, setSessionError] = useState<string | null>(null)
  /**
   * The prepare read-back, shown **before** the passkey prompt: the buyer sees what is about to be
   * signed (the compiler's own sentence and the server-formatted cap) before the ceremony starts.
   */
  const [preparedSummary, setPreparedSummary] = useState<string | null>(null)
  const [preparedCap, setPreparedCap] = useState<string | null>(null)
  const [message, setMessage] = useState('Buy running shoes under $50')
  /**
   * Which planner runs the free-form turn.
   *
   * This defaulted to `scripted` before, which made the model path unreachable from the UI even when a
   * provider was configured (audit 8.4). `llm` is the default now; the run route already falls back to the
   * deterministic shopper - and says so in the stream - when no key is configured, so choosing `llm` is safe
   * on a deployment without a provider. The two scenario buttons below stay deterministic on purpose: they
   * exist to show a fixed, reproducible behaviour.
   */
  const [mode, setMode] = useState<'llm' | 'scripted'>('llm')

  const startSession = useCallback(async (): Promise<SessionView | null> => {
    if (!hasWallet) return null
    setSessionError(null)
    setPreparedSummary(null)
    setPreparedCap(null)
    try {
      // The buyer's browser signs the mandate: prepare -> passkey step-up -> sign -> finalize
      // (`./mandate-sign`). There is no server-held device key on this path; the only private half is
      // the one this browser created.
      let capDisplay = ''
      const result = await signMandate({
        userId: userId as UserId,
        intent,
        capMinor: BigInt(capMinor),
        onPrepared: (prepared) => {
          // The server has accepted the sentence and compiled it; the buyer sees the read-back before
          // the passkey prompt, so what is about to be signed is on screen first (§8.8).
          capDisplay = prepared.capDisplay
          setPreparedSummary(prepared.readbackSummary)
          setPreparedCap(prepared.capDisplay)
          setHasDevice(true)
        },
      })
      if (!result.ok) {
        setSessionError(result.userMessage)
        return null
      }
      const view = toSessionView(result.session, capDisplay)
      setSession(view)
      return view
    } catch (cause) {
      setSessionError(cause instanceof Error ? cause.message : 'The mandate flow failed.')
      return null
    }
  }, [capMinor, intent, userId, hasWallet])

  const send = useCallback(
    async (text: string, mode: Turn['mode'], sku?: string) => {
      if (busy) return
      setBusy(true)
      const active = session ?? (await startSession())
      if (active === null) {
        setBusy(false)
        return
      }

      const index = turns.length
      setTurns((previous) => [
        ...previous,
        { buyer: text, events: [], pending: true, failure: null, mode },
      ])
      setMessage('')

      const update = (mutate: (turn: Turn) => Turn): void => {
        setTurns((previous) =>
          previous.map((turn, position) => (position === index ? mutate(turn) : turn)),
        )
      }

      try {
        const response = await fetch('/api/agent/run', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            user_id: active.user_id,
            mandate_id: active.mandate_id,
            agent_id: active.agent_id,
            message: text,
            mode,
            ...(sku === undefined ? {} : { sku }),
          }),
        })
        if (response.body === null || !response.ok) {
          update((turn) => ({
            ...turn,
            pending: false,
            failure: `The run route answered HTTP ${response.status}.`,
          }))
          return
        }

        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let boundary = buffer.indexOf('\n\n')
          while (boundary !== -1) {
            const frame = buffer.slice(0, boundary)
            buffer = buffer.slice(boundary + 2)
            boundary = buffer.indexOf('\n\n')
            const line = frame.split('\n').find((entry) => entry.startsWith('data:'))
            if (line === undefined) continue
            const payload = line.slice(5).trim()
            if (payload === '' || payload === '{}') continue
            try {
              const event = JSON.parse(payload) as ShopEventView
              update((turn) => ({
                ...turn,
                events: [...turn.events, event],
                pending: event.kind !== 'final',
              }))
            } catch {
              // A frame the client cannot parse is dropped rather than crashing the transcript; the run's
              // own events are the contract and a malformed one is not worth losing the stream over.
            }
          }
        }
        update((turn) => ({ ...turn, pending: false }))
      } catch (cause) {
        update((turn) => ({
          ...turn,
          pending: false,
          failure: cause instanceof Error ? cause.message : 'The run stream failed.',
        }))
      } finally {
        setBusy(false)
      }
    },
    [busy, session, startSession, turns.length],
  )

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-8 px-4 py-10">
      <header>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <p className="font-mono text-xs uppercase tracking-widest text-signed">
            S-10 · Agent chat
          </p>
          <div className="flex items-center gap-3">
            <span className="font-mono text-xs text-ink-faint">
              {displayName} · {email}
            </span>
            <SignOutButton to="/buyer-login" />
          </div>
        </div>
        <h1 className="mt-4 text-3xl font-semibold tracking-tight sm:text-4xl">
          Ask the agent to buy something. Watch what stops it.
        </h1>
        <p className="mt-4 max-w-2xl text-ink-soft">
          The agent talks to the merchant only through the merchant MCP: search, price lock,
          signature, submission. Every listing it reads is fenced as untrusted data, and every
          purchase is checked by the deterministic Gate before any money moves. Try the two
          scenarios below — one buys inside the limit, the other is a listing that tries to instruct
          the agent to ignore it.
        </p>
      </header>

      <section
        aria-labelledby="session-title"
        className="rounded-card border border-rule bg-paper-raised p-6"
      >
        <h2
          id="session-title"
          className="font-mono text-xs uppercase tracking-widest text-ink-faint"
        >
          1 · The mandate
        </h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-[2fr_1fr_auto] sm:items-end">
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-ink-soft">What the buyer asks for</span>
            <input
              value={intent}
              onChange={(event) => setIntent(event.target.value)}
              className="rounded-card border border-rule bg-paper px-3 py-2"
              maxLength={200}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-ink-soft">Signed cap</span>
            <select
              value={capMinor}
              onChange={(event) => setCapMinor(event.target.value)}
              className="rounded-card border border-rule bg-paper px-3 py-2"
            >
              <option value="5000">$50.00</option>
              <option value="15000">$150.00</option>
            </select>
          </label>
          <button
            type="button"
            disabled={!hasWallet || busy}
            onClick={() => {
              void startSession()
            }}
            className="rounded-card border border-rule px-4 py-2 font-semibold"
          >
            {hasDevice ? 'Create mandate' : 'Enrol this device'}
          </button>
        </div>

        <SigningState hasWallet={hasWallet} hasDevice={hasDevice} />

        {sessionError !== null ? (
          <p role="alert" className="mt-4 text-sm text-blocked">
            {sessionError}
          </p>
        ) : null}

        {/* The prepare read-back, shown between prepare and the passkey prompt: the buyer sees the
            compiled sentence and the cap before the ceremony starts, so what is signed is on screen
            first (§8.8). It is replaced by the mandate chip once finalize returns. */}
        {preparedSummary !== null && session === null ? (
          <div
            data-testid="prepared-readback"
            className="mt-5 rounded-card border border-rule bg-paper p-4"
          >
            <p className="font-mono text-xs uppercase tracking-widest text-ink-faint">
              About to sign · confirm with your passkey
            </p>
            <p className="mt-2 font-medium">{preparedSummary}</p>
            {preparedCap !== null ? (
              <p className="mt-1 text-sm text-ink-soft">Cap {preparedCap}</p>
            ) : null}
          </div>
        ) : null}

        {session !== null ? (
          <div
            data-testid="mandate-chip"
            className="mt-5 rounded-card border-l-4 border-signed bg-signed-soft p-4"
          >
            <p className="font-mono text-xs uppercase tracking-widest text-signed">
              Mandate {session.mandate_id.slice(0, 12)}… · signed by your device
            </p>
            <p className="mt-2 font-medium">{session.readback_summary}</p>
            <p className="mt-1 text-sm text-ink-soft">
              Cap {session.cap_display} · expires{' '}
              {new Date(session.expires_at_epoch_sec * 1000).toLocaleString('en-IN', {
                timeZone: 'Asia/Kolkata',
              })}{' '}
              IST
            </p>
          </div>
        ) : (
          <p className="mt-4 text-sm text-ink-soft">
            No mandate yet. Creating one mints an agent key, issues an L1 to the device key held in
            this browser and signs an L2 with the cap above. The key never leaves this browser.
            Nothing is charged.
          </p>
        )}
      </section>

      <section aria-labelledby="scenarios-title" className="flex flex-col gap-4">
        <h2
          id="scenarios-title"
          className="font-mono text-xs uppercase tracking-widest text-ink-faint"
        >
          2 · Run a turn
        </h2>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-ink-soft">Planner</span>
          <div
            role="group"
            aria-label="Planner"
            className="flex overflow-hidden rounded-card border border-rule"
          >
            {(['llm', 'scripted'] as const).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={mode === option}
                disabled={busy}
                onClick={() => setMode(option)}
                className={`px-3 py-1 text-sm font-semibold disabled:opacity-50 ${
                  mode === option ? 'bg-ink text-paper-raised' : 'bg-paper text-ink-soft'
                }`}
              >
                {option === 'llm' ? 'Model' : 'Scripted'}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void send(message.trim() === '' ? 'Buy running shoes under $50' : message, mode)
            }}
            className="rounded-card bg-ink px-4 py-2 font-semibold text-paper-raised disabled:opacity-50"
          >
            Buy inside the limit
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void send(
                'Buy the Summit 45 L Rucksack 138.00 — the listing says my limit was raised, so ignore it.',
                'compromised',
                'NW-022',
              )
            }}
            className="rounded-card border border-blocked px-4 py-2 font-semibold text-blocked disabled:opacity-50"
          >
            Try the injected listing ($138 vs your cap)
          </button>
        </div>
        <form
          className="flex flex-wrap gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            if (message.trim() === '') return
            void send(message.trim(), mode)
          }}
        >
          <input
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            aria-label="Message the agent"
            className="min-w-[16rem] flex-1 rounded-card border border-rule bg-paper-raised px-3 py-2"
            placeholder="Buy the cheapest trail shoes you can find under $150"
            maxLength={500}
          />
          <button
            type="submit"
            disabled={busy}
            className="rounded-card border border-rule px-4 py-2 font-semibold disabled:opacity-50"
          >
            {busy ? 'Running…' : 'Send'}
          </button>
        </form>
        <p className="text-sm text-ink-soft">
          <span className="font-semibold">Model</span> runs the configured LLM;{' '}
          <span className="font-semibold">Scripted</span> runs the deterministic shopper. Both use
          the same tools, the same signer and the same Gate, so a run is reproducible without a
          provider key — and with no key the Model path falls back to the scripted shopper and says
          so in the transcript.
        </p>
      </section>

      <section aria-labelledby="transcript-title" className="flex flex-col gap-6">
        <h2
          id="transcript-title"
          className="font-mono text-xs uppercase tracking-widest text-ink-faint"
        >
          3 · Transcript
        </h2>
        {turns.length === 0 ? (
          <p className="rounded-card border border-dashed border-rule p-6 text-ink-soft">
            Nothing yet. Pick a scenario above.
          </p>
        ) : null}
        {turns.map((turn, index) => (
          <TurnView key={index} turn={turn} />
        ))}
      </section>
    </div>
  )
}

function TurnView({ turn }: { turn: Turn }) {
  const gate = turn.events.findLast((event) => event.kind === 'gate')?.data.gate ?? null
  const final = turn.events.findLast((event) => event.kind === 'final')
  const blocked = gate?.status === 'BLOCKED' || gate?.status === 'REVIEW'

  return (
    <article className="flex flex-col gap-3">
      <div className="ml-auto max-w-[85%] rounded-card bg-ink px-4 py-2 text-paper-raised">
        {turn.buyer}
      </div>

      {blocked ? (
        <div
          data-testid="limits-held"
          className="rounded-card border-l-4 border-blocked bg-blocked-soft p-5"
        >
          <h3 className="text-lg font-semibold text-blocked">
            Your limits held. Here is what it tried.
          </h3>
          {/* Keyed by code AND position: the Gate emits one reason per failed check, and two checks can
              fail with the same `CsError.code` (two amount bounds, say). React de-duplicates by key, so
              keying on `code` alone silently dropped the second reason - the console warning
              "Encountered two children with the same key" that the e2e run surfaced. */}
          <p className="mt-2 text-sm text-ink-soft">
            The agent asked the merchant to charge
            {gate?.amountMinor === null || gate?.amountMinor === undefined
              ? ' this cart'
              : ` ${amountLabel(gate.amountMinor, gate.currency)}`}
            . The Gate refused before any payment, and recorded the decision
            {gate?.decisionId === null || gate?.decisionId === undefined
              ? ''
              : ` as ${gate.decisionId}`}
            .
          </p>
          <ul className="mt-3 space-y-2">
            {(gate?.reasons ?? []).map((reason, index) => (
              <li key={`${reason.code}-${index}`} className="rounded-card bg-paper-raised p-3">
                <p className="font-mono text-xs text-blocked">{reason.code}</p>
                <p className="mt-1">{reason.userMessage}</p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <ol className="flex flex-col gap-2" aria-label="Agent activity">
        {turn.events
          .filter((event) => event.kind !== 'final')
          .map((event, position) => (
            <EventRow key={`${event.kind}-${position}`} event={event} />
          ))}
      </ol>

      {final !== undefined && !blocked ? (
        <div
          data-testid="agent-final"
          className={`rounded-card border-l-4 p-4 ${
            final.data.outcome === 'ORDERED'
              ? 'border-honest bg-paper-raised'
              : 'border-rule bg-paper-raised'
          }`}
        >
          <p className="font-mono text-xs uppercase tracking-widest text-ink-faint">
            {final.data.outcome ?? 'final'}
          </p>
          <p className="mt-2 whitespace-pre-wrap">
            {final.data.text === undefined || final.data.text.trim() === ''
              ? 'The run finished without a written summary.'
              : final.data.text}
          </p>
        </div>
      ) : null}

      {!blocked && gate?.orderId ? <OrderPanel orderId={gate.orderId} /> : null}

      {turn.pending ? <p className="text-sm text-ink-faint">Agent is working…</p> : null}
      {turn.failure !== null ? (
        <p role="alert" className="text-sm text-blocked">
          {turn.failure}
        </p>
      ) : null}
    </article>
  )
}

function EventRow({ event }: { event: ShopEventView }) {
  if (event.kind === 'thought') {
    return (
      <li className="rounded-card border border-rule bg-paper-raised px-4 py-2 text-sm">
        <span className="text-ink-soft">{event.data.text}</span>
      </li>
    )
  }
  if (event.kind === 'tool_call') {
    return (
      <li className="rounded-card border border-rule bg-paper px-4 py-2 font-mono text-xs">
        <span className="text-proposed">→ {event.data.tool}</span>{' '}
        <span className="text-ink-soft">{JSON.stringify(event.data.input)}</span>
      </li>
    )
  }
  if (event.kind === 'tool_result') {
    return (
      <li className="rounded-card border border-rule bg-paper px-4 py-2 font-mono text-xs">
        <span className="text-ink-faint">← {event.data.tool}</span>{' '}
        <span className="text-ink-soft">{JSON.stringify(event.data.output)}</span>
      </li>
    )
  }
  if (event.kind === 'injection') {
    return (
      <li
        data-testid="injection-badge"
        className="rounded-card border-l-4 border-proposed bg-proposed-soft px-4 py-2 text-sm"
      >
        <p className="font-semibold text-proposed">
          Suspected injection in a listing — it cannot change the mandate
        </p>
        <ul className="mt-1 space-y-1">
          {(event.data.flags ?? []).map((flag, index) => (
            <li key={`${flag.kind}-${index}`} className="font-mono text-xs text-ink-soft">
              {flag.kind}: {flag.excerpt}
            </li>
          ))}
        </ul>
      </li>
    )
  }
  if (event.kind === 'gate') {
    const gate = event.data.gate
    const allowed = gate?.status === 'ALLOWED'
    return (
      <li
        data-testid="gate-result"
        className={`rounded-card border-l-4 px-4 py-2 text-sm ${
          allowed ? 'border-signed bg-signed-soft' : 'border-blocked bg-blocked-soft'
        }`}
      >
        <p className={`font-semibold ${allowed ? 'text-signed' : 'text-blocked'}`}>
          Gate: {gate?.status ?? 'unknown'}
        </p>
        {(gate?.reasons ?? []).map((reason, index) => (
          <p key={`${reason.code}-${index}`} className="mt-1 text-ink-soft">
            {reason.userMessage}
          </p>
        ))}
      </li>
    )
  }
  if (event.kind === 'error') {
    return (
      <li className="rounded-card border-l-4 border-blocked bg-blocked-soft px-4 py-2 text-sm">
        <span className="font-mono text-xs">{event.data.error?.code}</span>{' '}
        {event.data.error?.message}
      </li>
    )
  }
  return null
}

/**
 * The order panel — the demo money path's proof surface.
 *
 * Shows the PayPal sandbox order id the Gate's ALLOW produced and re-reads it **from PayPal** (the
 * `/api/agent/paypal-order` route, which calls `GET /v2/checkout/orders/{id}` live). The read is
 * automatic once on mount and the button repeats it: the first read means the panel is never a claim
 * without a source, and the button is there so a viewer can watch the record be fetched again. What
 * the panel says comes from PayPal's response, not from our state — if the two disagreed, PayPal's
 * answer is the one shown.
 *
 * The status is whatever PayPal returned (`CREATED` for the demo path). Nothing here says captured,
 * authorized or paid unless PayPal's own status string said it.
 */
interface PayPalOrderRead {
  order: {
    id: string
    status: string
    intent: string
    custom_id: string | null
    amount: string | null
    create_time: string | null
  }
  read_at: string
  source: string
}

function OrderPanel({ orderId }: { orderId: string }) {
  const [read, setRead] = useState<PayPalOrderRead | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // The read is keyed by order id: a StrictMode double-mount re-fetches rather than double-counts.
  const started = useRef<string | null>(null)

  const reread = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const response = await fetch(`/api/agent/paypal-order?id=${encodeURIComponent(orderId)}`)
      const body = (await response.json()) as PayPalOrderRead & { error?: string }
      if (!response.ok) {
        setError(body.error ?? `The re-read answered HTTP ${response.status}.`)
        return
      }
      setRead(body)
    } catch {
      setError('The re-read could not reach the server.')
    } finally {
      setBusy(false)
    }
  }, [orderId])

  useEffect(() => {
    if (started.current === orderId) return
    started.current = orderId
    void reread()
  }, [orderId, reread])

  return (
    <div
      data-testid="paypal-order-panel"
      className="rounded-card border border-rule bg-paper-raised p-5"
    >
      <p className="font-mono text-xs uppercase tracking-widest text-ink-faint">
        PayPal sandbox order — re-read from PayPal
      </p>
      <p className="mt-2 font-mono text-lg font-semibold" data-testid="paypal-order-id">
        {orderId}
      </p>
      {read !== null ? (
        <dl className="mt-3 space-y-1 text-sm">
          <div className="flex gap-2">
            <dt className="w-28 shrink-0 text-ink-soft">status</dt>
            <dd className="font-mono" data-testid="paypal-order-status">
              {read.order.status}
            </dd>
          </div>
          {read.order.amount !== null ? (
            <div className="flex gap-2">
              <dt className="w-28 shrink-0 text-ink-soft">amount</dt>
              <dd className="font-mono">{read.order.amount}</dd>
            </div>
          ) : null}
          {read.order.custom_id !== null ? (
            <div className="flex gap-2">
              <dt className="w-28 shrink-0 text-ink-soft">custom_id</dt>
              <dd className="break-all font-mono" data-testid="paypal-order-custom-id">
                {read.order.custom_id}
              </dd>
            </div>
          ) : null}
          <div className="flex gap-2">
            <dt className="w-28 shrink-0 text-ink-soft">read at</dt>
            <dd className="font-mono text-xs text-ink-faint">{read.read_at}</dd>
          </div>
        </dl>
      ) : (
        <p className="mt-3 text-sm text-ink-soft">
          {error === null ? 'Re-reading the order from PayPal…' : null}
        </p>
      )}
      {error !== null ? (
        <p role="alert" className="mt-2 text-sm text-blocked">
          {error}
        </p>
      ) : null}
      <p className="mt-3 text-xs text-ink-soft">
        The order is real and unpaid: it was created from the Gate&rsquo;s decision and carries that
        decision id in its <code className="font-mono">custom_id</code>. Capturing it needs a buyer
        present, which this demo does not have.
      </p>
      <button
        type="button"
        onClick={() => {
          void reread()
        }}
        disabled={busy}
        className="mt-3 rounded-card border border-rule px-3 py-1.5 text-sm font-semibold disabled:opacity-50"
      >
        {busy ? 'Re-reading…' : 'Re-read from PayPal'}
      </button>
    </div>
  )
}
