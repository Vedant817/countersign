import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ok } from '@countersign/core'

vi.mock('@/lib/auth', () => ({ requireBuyer: vi.fn(async () => ok({ id: 'usr_buyer' })) }))
vi.mock('@countersign/db', () => ({ listWalletsForUser: vi.fn(async () => ok([])) }))
vi.mock('next/navigation', () => ({
  redirect: vi.fn((path: string) => {
    throw new Error(path)
  }),
}))
import WalletPage from './page'

describe('Wallet next destination', () => {
  it.each(['/agent', '/agent?intent=shoes'])(
    'keeps internal path %s in the link and form',
    async (next) => {
      const html = renderToStaticMarkup(
        await WalletPage({ searchParams: Promise.resolve({ next }) }),
      )
      expect(html).toContain(`href="${next}"`)
      expect(html).toContain(`name="next" value="${next}"`)
    },
  )
  it.each(['https://evil.test', '//evil.test', '/\\evil.test', ['/agent', '//evil.test']])(
    'refuses unsafe or repeated next %s',
    async (next) => {
      const html = renderToStaticMarkup(
        await WalletPage({ searchParams: Promise.resolve({ next }) }),
      )
      expect(html).toContain('name="next" value="/wallet"')
      expect(html).not.toContain('evil.test')
    },
  )
})
