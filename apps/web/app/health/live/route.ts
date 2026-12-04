/** Process liveness has no imports, network calls, audit writes or configuration requirements. */
export const dynamic = 'force-dynamic'

export function GET(): Response {
  return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } })
}
