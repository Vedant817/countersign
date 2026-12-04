import { publicBaseUrl } from '@/lib/public-base-url'
import { routeBoundary } from '@/lib/route-boundary'
import { NextResponse } from 'next/server'
import { z } from 'zod'

import { csError } from '@countersign/core'
import { getMerchantByPaypalMerchantId } from '@countersign/db'
import { createCheckout } from '@countersign/gate'

import { DELIVERY_COUNTRIES } from '@/lib/delivery'
import { merchantIdentity } from '@/lib/merchant'
import { requireRegisteredStore } from '@/lib/registered-store'
import { shopCatalog } from '../catalog'
import { shopCheckout } from '../checkout-store'

const MAX_QTY = 1000

function field(form: FormData, name: string): string {
  const value = form.get(name)
  return typeof value === 'string' ? value : ''
}

function productPath(sku: string, message: string, qty: string, country: string): string {
  const query = new URLSearchParams({ error: message, qty, country })
  return `/shop/${encodeURIComponent(sku)}?${query}`
}

async function handlePOST(request: Request): Promise<Response> {
  const contentType = request.headers.get('content-type') ?? ''
  if (!/^(application\/x-www-form-urlencoded|multipart\/form-data)(;|$)/i.test(contentType)) {
    return Response.json(
      { error: csError('CS_VALIDATION', 'A checkout form is required.') },
      { status: 415 },
    )
  }
  if (Number(request.headers.get('content-length')) > 65_536) {
    return Response.json(
      { error: csError('CS_VALIDATION', 'The checkout form is too large.') },
      { status: 413 },
    )
  }
  let form: FormData
  try {
    form = await request.formData()
  } catch {
    return Response.json(
      { error: csError('CS_VALIDATION', 'The checkout form could not be read.') },
      { status: 400 },
    )
  }
  const wire = z.strictObject({
    sku: z.string().max(32),
    qty: z.string().max(4),
    shipToCountry: z.string().max(2).optional(),
  })
  const entries = [...form.entries()]
  if (
    new Set(entries.map(([key]) => key)).size !== entries.length ||
    !wire.safeParse(Object.fromEntries(entries)).success
  ) {
    return Response.json(
      { error: csError('CS_VALIDATION', 'The checkout form fields are invalid.') },
      { status: 400 },
    )
  }
  const sku = field(form, 'sku').trim()

  if (!/^[A-Z0-9][A-Z0-9-]{1,31}$/.test(sku)) {
    return NextResponse.redirect(new URL('/shop', publicBaseUrl()), 303)
  }

  const rawQty = field(form, 'qty').trim()
  const requestedCountry = field(form, 'shipToCountry').trim().toUpperCase()
  const qty = Number(rawQty)
  if (!/^\d{1,4}$/.test(rawQty) || !Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) {
    return NextResponse.redirect(
      new URL(
        productPath(
          sku,
          `Pick a quantity between 1 and ${MAX_QTY}.`,
          rawQty.slice(0, 4),
          requestedCountry.slice(0, 2),
        ),
        publicBaseUrl(),
      ),
      303,
    )
  }

  const found = await shopCatalog.findProductBySku(sku)
  if (!found.ok || found.value === undefined) {
    return Response.json(
      { error: csError('CS_NOT_FOUND', 'This product is unavailable.') },
      { status: 404 },
    )
  }
  const shipToCountry = found.value.digital ? 'ZZ' : requestedCountry
  if (!found.value.digital && !DELIVERY_COUNTRIES.includes(shipToCountry)) {
    return NextResponse.redirect(
      new URL(
        productPath(sku, 'Choose a supported delivery country.', rawQty, ''),
        publicBaseUrl(),
      ),
      303,
    )
  }
  const merchant = merchantIdentity()
  if (!merchant.ok) {
    // Configuration, not the buyer's fault: a 503 with a sentence beats signing a fabricated merchant
    // name into a checkout JWT (D-040, D-053).
    return Response.json(
      { error: { code: merchant.error.code, message: merchant.error.message } },
      {
        status: 503,
      },
    )
  }

  const registered = await requireRegisteredStore(merchant.value.id, getMerchantByPaypalMerchantId)
  if (!registered.ok)
    return Response.json(
      { error: { code: registered.error.code, message: registered.error.userMessage } },
      { status: 503 },
    )

  const result = await createCheckout(
    { catalog: shopCatalog, checkout: shopCheckout },
    {
      merchantId: merchant.value.id,
      merchantName: merchant.value.name,
      merchantWebsite: merchant.value.website,
      lines: [{ sku, qty }],
      shipToCountry,
      nowSec: Math.floor(Date.now() / 1000),
    },
  )

  if (!result.ok) {
    return NextResponse.redirect(
      new URL(productPath(sku, result.error.userMessage, rawQty, shipToCountry), publicBaseUrl()),
      303,
    )
  }

  return NextResponse.redirect(
    new URL(
      `/shop/checkout/${encodeURIComponent(result.value.checkoutId)}?country=${encodeURIComponent(shipToCountry)}`,
      publicBaseUrl(),
    ),
    303,
  )
}

export const POST = routeBoundary(handlePOST, { maxBytes: 65536 })
