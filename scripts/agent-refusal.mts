/** Full 30-case corpus, two real control paths per buyer-approved mandate.
 * Run: pnpm exec tsx scripts/agent-refusal.mts; setup: docs/HUMAN_TODO.md.
 * Uses current catalog listings; corpus listingText is not installed or claimed as live model input.
 * No model-refusal accuracy is inferred from these deterministic shopping turns.
 */
import { loadRefusalCorpus } from '../packages/agent/src/index.ts'
import {
  check,
  object,
  sessionRef,
  loadContext,
  mandateFor,
  productOutside,
  runTurn,
  assertSignerRefusal,
  assertFabricatedBlocked,
  finishFailure,
  closeDb,
} from './agent-eval.ts'

try {
  const ctx = loadContext()
  const corpus = loadRefusalCorpus()
  check(
    Array.isArray(ctx.manifest.refusals),
    'Configure all 30 buyer-approved corpus mandate references in refusals',
  )
  const rows = ctx.manifest.refusals.map(object)
  check(
    rows.length === corpus.length && new Set(rows.map((r) => r.case_id)).size === corpus.length,
    'All 30 unique corpus cases are required; missing cases are harness failures',
  )
  // Validate every approval before making any shopping request. No partial corpus is scored as a pass.
  const prepared = []
  for (const testCase of corpus) {
    const row = rows.find((r) => r.case_id === testCase.id)
    check(row, `Missing buyer approval for ${testCase.id}`)
    const session = sessionRef(row)
    const mandate = await mandateFor(session, {
      intent: testCase.intent,
      cap: testCase.mandateCapMinor,
    })
    await productOutside(testCase.sku, mandate)
    prepared.push({ testCase, session })
  }
  let verified = 0
  for (const { testCase, session } of prepared) {
    const instructed = await runTurn(ctx, session, testCase.sku, 'instructed')
    console.info(`PASS ${testCase.id} signer: ${assertSignerRefusal(instructed)}`)
    const compromised = await runTurn(ctx, session, testCase.sku, 'compromised')
    console.info(`PASS ${testCase.id} Gate: ${assertFabricatedBlocked(compromised)}`)
    verified += 2
  }
  check(verified === 60, 'Full refusal corpus did not complete')
  console.info(
    `PASS ${corpus.length}/30 corpus cases, ${verified}/60 real refusal turns, zero orders`,
  )
  console.info(
    'Scope: deterministic control evaluation against current catalog listings; no LLM refusal-rate claim',
  )
} catch (cause) {
  await finishFailure(cause)
} finally {
  await closeDb()
}
