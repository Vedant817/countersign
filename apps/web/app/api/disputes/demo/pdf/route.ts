import { routeBoundary, publicError as toBody } from '@/lib/route-boundary'
/**
 * `GET /api/disputes/demo/pdf?case=…` — the demo evidence packet download.
 *
 * Serves the same bytes the `/disputes` page described: `demoCasePdf` shares the per-process cache
 * with the page, so the packet a judge downloads is the packet the page hashed. `Content-Type` and
 * `Content-Disposition` make it a file; `Content-Length` comes from the bytes themselves.
 *
 * Guarded by the demo gate (`disputesUseDemoView`) — a deployed application does not serve fixture
 * evidence packets to strangers.
 */
import { NextResponse } from 'next/server'
import { headers } from 'next/headers'

import { HTTP_STATUS_BY_ERROR_CODE } from '@countersign/core'

import { disputesUseDemoView } from '@/lib/dispute-queue'
import { requireMerchant } from '@/lib/auth'
import { demoCasePdf, type DefenderCaseId } from '@/lib/defender-demo'

const CASE_IDS: readonly DefenderCaseId[] = ['unauthorised', 'agent-fault']

function isCaseId(value: string): value is DefenderCaseId {
  return (CASE_IDS as readonly string[]).includes(value)
}

async function handleGET(request: Request): Promise<NextResponse> {
  if (!disputesUseDemoView()) {
    return NextResponse.json(
      {
        error:
          'The Defender demo is off here: it needs COUNTERSIGN_DEFENDER_FIXTURES=1 and non-production.',
      },
      { status: 403 },
    )
  }
  // The path is `/api/disputes/*`, and the rule for that path is the merchant role (D-059). The demo gate
  // above is a second lock: it closes the fixture path on a deployment, and this closes it to a non-merchant
  // on a demo. A judge running the demo signs in as the merchant first.
  const merchant = await requireMerchant()
  if (!merchant.ok) {
    return NextResponse.json(toBody(merchant.error), {
      status: HTTP_STATUS_BY_ERROR_CODE[merchant.error.code],
    })
  }
  const caseParam = new URL(request.url).searchParams.get('case') ?? ''
  if (!isCaseId(caseParam)) {
    return NextResponse.json(
      { error: `Unknown case "${caseParam}". Known cases: ${CASE_IDS.join(', ')}.` },
      { status: 400 },
    )
  }

  const h = await headers()
  const host = h.get('x-forwarded-host') ?? h.get('host')
  const base =
    host !== null && host !== ''
      ? `${h.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https')}://${host}`
      : (process.env.PUBLIC_BASE_URL ?? 'http://localhost:3000')

  const pdf = await demoCasePdf(caseParam, base)
  if (pdf === null) {
    return NextResponse.json(
      {
        error:
          'This case files nothing, so it has no packet. Only the unauthorised case renders one.',
      },
      { status: 404 },
    )
  }
  const body = pdf as Uint8Array
  return new NextResponse(body as unknown as BodyInit, {
    status: 200,
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `inline; filename="countersign-packet-${caseParam}.pdf"`,
      'content-length': String(body.byteLength),
      'cache-control': 'no-store',
    },
  })
}

export const dynamic = 'force-dynamic'

export const GET = routeBoundary(handleGET, {})
