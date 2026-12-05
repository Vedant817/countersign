import { z } from 'zod'
import { csError } from './errors'
import { envSchema } from './env'
import { publicBaseUrl } from './public-base-url'

const nonempty = z.string().trim().min(1)
const privateGateKey = nonempty.refine((raw) => {
  try {
    const jwk: unknown = JSON.parse(raw)
    return z
      .object({
        kty: z.literal('OKP'),
        crv: z.literal('Ed25519'),
        x: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
        d: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
      })
      .safeParse(jwk).success
  } catch {
    return false
  }
}, 'GATE_SIGNING_KEY must be a private Ed25519 JWK')

/** A separate schema preserves the existing shared Env contract and development/test behavior. */
export const productionEnvSchema = envSchema
  .extend({
    NODE_ENV: z.literal('production'),
    PAYPAL_WEBHOOK_ID: nonempty,
    OPENAI_BASE_URL: z.string().url().optional(),
    PRIVACY_PSEUDONYM_SALT: z.string().trim().min(32),
    MERCHANT_ID: nonempty,
    MERCHANT_NAME: nonempty,
    MERCHANT_WEBSITE: z.string().url(),
    PAYPAL_MERCHANT_ID: z.string().regex(/^[A-Z0-9]{13}$/),
    GATE_SIGNING_KEY: privateGateKey,
  })
  .superRefine((value, context) => {
    try {
      publicBaseUrl({ PUBLIC_BASE_URL: value.PUBLIC_BASE_URL, NODE_ENV: value.NODE_ENV })
    } catch {
      context.addIssue({
        code: 'custom',
        path: ['PUBLIC_BASE_URL'],
        message: 'A canonical HTTPS origin without a trailing slash is required',
      })
    }
    const ai = [
      'OPENAI_API_KEY',
      'LLM_MAIN_MODEL',
      'LLM_CHEAP_MODEL',
      'MODAL_PROXY_TOKEN_ID',
      'MODAL_PROXY_TOKEN_SECRET',
    ].some((key) => Boolean(value[key]))
    if (ai) {
      for (const key of [
        'OPENAI_API_KEY',
        'OPENAI_BASE_URL',
        'LLM_MAIN_MODEL',
        'LLM_CHEAP_MODEL',
      ]) {
        if (typeof value[key] !== 'string' || !value[key].trim())
          context.addIssue({ code: 'custom', path: [key], message: 'Required when AI is enabled' })
      }
      let modal = false
      try {
        modal = new URL(value.OPENAI_BASE_URL ?? '').hostname.endsWith('.modal.direct')
      } catch {
        /* URL schema reports the invalid field. */
      }
      if (modal) {
        for (const key of ['MODAL_PROXY_TOKEN_ID', 'MODAL_PROXY_TOKEN_SECRET']) {
          if (typeof value[key] !== 'string' || !value[key].trim())
            context.addIssue({
              code: 'custom',
              path: [key],
              message: 'Required for Modal direct authentication',
            })
        }
      }
    }
  })

/** Names only in startup diagnostics: never stringify rejected configuration or secret values. */
export function validateProductionEnvironment(
  source: Readonly<Record<string, string | undefined>> = process.env,
): void {
  const candidate = { ...source }
  for (const key of [
    'OPENAI_API_KEY',
    'OPENAI_BASE_URL',
    'LLM_MAIN_MODEL',
    'LLM_CHEAP_MODEL',
    'MODAL_PROXY_TOKEN_ID',
    'MODAL_PROXY_TOKEN_SECRET',
  ]) {
    if (candidate[key]?.trim() === '') delete candidate[key]
  }
  const result = productionEnvSchema.safeParse(candidate)
  if (!result.success) {
    const keys = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))]
    throw csError(
      'CS_VALIDATION',
      `Invalid production environment: ${keys.join(', ')}. See docs/DEPLOY.md.`,
    )
  }
}
