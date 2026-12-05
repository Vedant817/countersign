'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useState } from 'react'
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@ui-sdk/react/popover'

const primary = [
  ['/agent', 'Agent chat'],
  ['/shop', 'Storefront'],
  ['/wallet', 'Wallet'],
  ['/disputes', 'Disputes'],
] as const

const more = [
  ['/buyer-login', 'Buyer sign in'],
  ['/login', 'Merchant sign in'],
  ['/merchant/settings', 'Merchant settings'],
  ['/intent', 'Intent compiler'],
  ['/regions', 'Coverage'],
  ['/status', 'Service status'],
  ['/lab/device-sign', 'Signing lab'],
  ['/judge', 'Demo guide'],
] as const

export function SiteNavigation() {
  const pathname = usePathname()
  const [open, setOpen] = useState(false)
  const isCurrent = (href: string) => pathname === href || pathname.startsWith(`${href}/`)

  return (
    <nav
      aria-label="Main navigation"
      className="flex flex-wrap items-center gap-x-1 gap-y-1 text-sm"
    >
      {primary.map(([href, label]) => (
        <Link
          key={href}
          href={href}
          aria-current={isCurrent(href) ? 'page' : undefined}
          className="nav-link"
        >
          {label}
        </Link>
      ))}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger className="nav-link min-h-11 rounded-card border border-rule px-3">
          More
        </PopoverTrigger>
        <PopoverContent className="navigation-popup">
          <PopoverTitle className="px-3 py-2 text-base font-semibold">
            Tools and account
          </PopoverTitle>
          <div className="grid gap-1">
            {more.map(([href, label]) => (
              <Link
                key={href}
                href={href}
                aria-current={isCurrent(href) ? 'page' : undefined}
                onClick={() => setOpen(false)}
                className="nav-link"
              >
                {label}
              </Link>
            ))}
          </div>
        </PopoverContent>
      </Popover>
    </nav>
  )
}
