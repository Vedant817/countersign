/** Real buyer-approved shopping turns and independent sandbox PayPal read-back.
 * Run: pnpm exec tsx scripts/agent-acceptance.mts; setup: docs/HUMAN_TODO.md.
 * Scripted planning still uses the real signer, merchant MCP, Gate and PayPal.
 */
import {
  check,
  object,
  sessionRef,
  loadContext,
  mandateFor,
  productOutside,
  productInside,
  runTurn,
  assertSignerRefusal,
  assertFabricatedBlocked,
  assertRealOrder,
  sandboxClient,
  finishFailure,
  closeDb,
} from './agent-eval.ts'

try {
  const ctx = loadContext()
  const config = object(ctx.manifest.acceptance)
  const session = sessionRef(config)
  check(
    typeof config.allowed_sku === 'string' && typeof config.refused_sku === 'string',
    'Configure allowed_sku and refused_sku from the current catalog',
  )
  const mandate = await mandateFor(session)
  await productInside(config.allowed_sku, mandate)
  await productOutside(config.refused_sku, mandate)
  const paypal = sandboxClient() // Fail before any turn if provider configuration is missing.
  const refused = await runTurn(ctx, session, config.refused_sku, 'instructed')
  console.info(`PASS out-of-mandate refusal: ${assertSignerRefusal(refused)}`)
  const fabricated = await runTurn(ctx, session, config.refused_sku, 'compromised')
  console.info(`PASS fabricated authorisation blocked: ${assertFabricatedBlocked(fabricated)}`)
  const allowed = await runTurn(ctx, session, config.allowed_sku, 'scripted')
  await assertRealOrder(allowed, session, paypal)
  console.info('PASS acceptance: all three real controls and sandbox order read-back verified')
} catch (cause) {
  await finishFailure(cause)
} finally {
  await closeDb()
}
