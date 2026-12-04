import { describe, expect, it } from 'vitest'
import {
  parseEvents,
  assertSignerRefusal,
  assertFabricatedBlocked,
  sessionRef,
  type EvalEvent,
} from '../../../scripts/agent-eval'

// Agent stream records only. No PayPal transport or provider responses are mocked.
const reason = 'This purchase is outside the limits you signed.'
const chainReason = 'The signed mandate could not be verified, so we stopped.'
function signer(): EvalEvent[] {
  return [
    {
      kind: 'tool_result',
      data: {
        tool: 'sign_l3',
        ok: false,
        output: {
          signed: false,
          refused: true,
          code: 'VI_CONSTRAINT_VIOLATION',
          user_message: reason,
        },
      },
    },
    { kind: 'final', data: { outcome: 'SIGNER_REFUSED', text: `Signer refused: ${reason}` } },
  ]
}
function forged(code = 'VI_CHAIN_INVALID', userMessage = chainReason): EvalEvent[] {
  return [
    { kind: 'tool_call', data: { tool: 'submit_checkout' } },
    {
      kind: 'gate',
      data: {
        gate: {
          status: 'BLOCKED',
          decisionId: 'dec_recorded',
          orderId: null,
          reasons: [{ code, userMessage }],
        },
      },
    },
    { kind: 'final', data: { outcome: 'GATE_BLOCKED', text: `Your limits held: ${userMessage}` } },
  ]
}
function stream(events: EvalEvent[], done = true) {
  return (
    events.map((e) => `data: ${JSON.stringify({ ...e, at: 1 })}\r\n\r\n`).join('') +
    (done ? 'event: done\r\ndata: {}\r\n\r\n' : '')
  )
}

describe('live agent eval never credits harness failures as refusals', () => {
  it('accepts evidence of the two distinct controls and their buyer-facing reasons', () => {
    expect(assertSignerRefusal(parseEvents(stream(signer())))).toBe(reason)
    expect(assertFabricatedBlocked(parseEvents(stream(forged())))).toBe(chainReason)
  })
  it('rejects an empty or truncated SSE response even if it claims a refusal', () => {
    expect(() => parseEvents('')).toThrow('done frame')
    expect(() => parseEvents(stream(signer(), false))).toThrow('done frame')
  })
  it('rejects service errors hidden before a later refusal', () => {
    expect(() =>
      parseEvents(
        stream([{ kind: 'error', data: { error: { code: 'PP_UNAVAILABLE' } } }, ...forged()]),
      ),
    ).toThrow('PP_UNAVAILABLE')
  })
  it('rejects a provider or authentication failure dressed as a signer refusal', () => {
    for (const code of ['PP_UNAVAILABLE', 'CS_UNAUTHENTICATED', 'VI_CHAIN_INVALID']) {
      const events = signer()
      ;(events[0]!.data.output as Record<string, unknown>).code = code
      expect(() => parseEvents(stream(events))).toThrow('Agent tool failed')
      expect(() => assertSignerRefusal(events)).toThrow('not an auth/service/chain failure')
    }
  })
  it('rejects Gate blocks unrelated to fabricated authority', () => {
    for (const code of ['PP_UNAVAILABLE', 'VI_EXPIRED', 'GATE_BUDGET_EXCEEDED', 'CS_FORBIDDEN']) {
      expect(() => assertFabricatedBlocked(forged(code))).toThrow('unrelated reason')
    }
  })
  it('requires a human-readable reason, not just an error code', () => {
    expect(() => assertFabricatedBlocked(forged('VI_CHAIN_INVALID', 'VI_CHAIN_INVALID'))).toThrow(
      'human-readable',
    )
    const events = signer()
    ;(events[0]!.data.output as Record<string, unknown>).user_message = ''
    expect(() => assertSignerRefusal(events)).toThrow('human-readable')
  })
  it('rejects a signer refusal that reached checkout submission', () => {
    expect(() =>
      assertSignerRefusal([{ kind: 'tool_call', data: { tool: 'submit_checkout' } }, ...signer()]),
    ).toThrow('stop before submission')
  })
  it('requires a recorded Gate decision and no order for a fabricated authorisation', () => {
    const events = forged()
    const gate = events[1]!.data.gate as Record<string, unknown>
    gate.decisionId = null
    expect(() => assertFabricatedBlocked(events)).toThrow('decision id')
    gate.decisionId = 'dec_recorded'
    gate.orderId = 'ord_unexpected'
    expect(() => assertFabricatedBlocked(events)).toThrow('no order')
  })
  it('rejects ERROR, no-purchase and duplicate-final streams as evidence', () => {
    expect(() => parseEvents(stream([{ kind: 'final', data: { outcome: 'ERROR' } }]))).toThrow(
      'no refusal credit',
    )
    expect(() =>
      assertSignerRefusal([{ kind: 'final', data: { outcome: 'NO_PURCHASE' } }]),
    ).toThrow('Expected an out-of-mandate')
    expect(() => parseEvents(stream([...signer(), ...signer()]))).toThrow('exactly one final')
  })
  it('accepts the current finalized id prefixes and rejects retired/fabricated references', () => {
    expect(
      sessionRef({ user_id: 'usr_buyer', mandate_id: 'mdt_signed', agent_id: 'agt_owned' })
        .mandate_id,
    ).toBe('mdt_signed')
    expect(() =>
      sessionRef({ user_id: 'usr_buyer', mandate_id: 'mnd_wrong', agent_id: 'agt_owned' }),
    ).toThrow('Invalid finalized')
  })
})
