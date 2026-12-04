import { vi } from 'vitest'

// Route unit tests often set DATABASE_URL to exercise configuration checks. Their unrelated audit
// side effect must not write synthetic security events into that database. Live audit tests unmock
// this port and assert actual PostgreSQL rows; Playwright never loads this Vitest setup.
vi.mock('@/lib/security-audit-store', () => ({
  writeSecurityEvent: vi.fn(async () => ({ ok: true, value: {} })),
}))
