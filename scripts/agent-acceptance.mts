/**
 * Agent evaluation requires the buyer's authenticated browser and device signature.
 * See docs/HUMAN_TODO.md: Agent evaluation after buyer signing.
 * This former CLI used the retired /api/agent/session endpoint and cannot create authority.
 */
console.error(
  'Browser buyer approval required. Follow docs/HUMAN_TODO.md: Agent evaluation after buyer signing.',
)
process.exitCode = 1
export {}
