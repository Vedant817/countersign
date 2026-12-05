'use client'

import Link from 'next/link'

export default function ErrorPage({ retry }: { readonly retry: () => void }) {
  return (
    <section aria-labelledby="page-error-title" className="mx-auto max-w-4xl px-4 py-10 sm:py-16">
      <div role="alert" className="rounded-card border border-blocked bg-blocked-soft p-6">
        <h1 id="page-error-title" className="text-2xl font-semibold">
          This page could not be loaded
        </h1>
        <p className="mt-3 max-w-prose text-ink-soft">
          We could not retrieve the information for this page. Try loading it again. If you were
          making a payment or approving a dispute, check its recorded status before repeating that
          action.
        </p>
        <div className="mt-5 flex flex-wrap items-center gap-4">
          <button
            type="button"
            onClick={retry}
            className="min-h-11 rounded-card bg-ink px-4 py-2 font-semibold text-paper"
          >
            Try loading again
          </button>
          <Link href="/status" className="underline underline-offset-4">
            Check service status
          </Link>
        </div>
      </div>
    </section>
  )
}
