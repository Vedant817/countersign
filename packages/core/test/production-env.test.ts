import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { validateProductionEnvironment } from '../src/production-env'

const complete = () => ({
  APP_ENV: 'render',
  NODE_ENV: 'production',
  PUBLIC_BASE_URL: 'https://shop.countersign.test',
  DATABASE_URL: 'postgres://localhost/countersign_test',
  SESSION_SECRET: randomBytes(32).toString('hex'),
  PAYPAL_ENV: 'sandbox',
  PAYPAL_API_BASE: 'https://api-m.sandbox.paypal.com',
  // Configuration fixtures only; no provider response or registration is claimed.
  PAYPAL_CLIENT_ID: randomUUID(),
  PAYPAL_CLIENT_SECRET: randomBytes(32).toString('hex'),
  PAYPAL_WEBHOOK_ID: randomUUID(),
  PAYPAL_MERCHANT_ID: 'ABCDEFGHIJKLM',
  MERCHANT_ID: 'store-test',
  MERCHANT_NAME: 'Test store',
  MERCHANT_WEBSITE: 'https://store.countersign.test',
  VI_SERVICE_URL: 'http://localhost:8100',
  VI_SERVICE_TOKEN: randomBytes(32).toString('hex'),
  VI_KEK: randomBytes(32).toString('base64'),
  VI_ISSUER_KID: 'issuer-test',
  VI_MERCHANT_KID: 'merchant-test',
  VI_ISSUER_URL: 'https://issuer.countersign.test',
  VI_AGENT_ISS: 'https://agent.countersign.test',
  GATE_KID: 'gate-test',
  GATE_SIGNING_KEY: JSON.stringify(
    generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' }),
  ),
  PRIVACY_PSEUDONYM_SALT: randomBytes(32).toString('hex'),
})

describe('production environment startup boundary', () => {
  it('accepts complete configuration without requiring optional AI', () => {
    expect(() => validateProductionEnvironment(complete())).not.toThrow()
  })
  it('treats blank optional AI settings as unset', () => {
    expect(() =>
      validateProductionEnvironment({
        ...complete(),
        OPENAI_API_KEY: '',
        OPENAI_BASE_URL: ' ',
        LLM_MAIN_MODEL: '',
        LLM_CHEAP_MODEL: '',
        MODAL_PROXY_TOKEN_ID: '',
        MODAL_PROXY_TOKEN_SECRET: '',
      }),
    ).not.toThrow()
  })
  it('requires an explicit API URL when AI is enabled', () => {
    expect(() =>
      validateProductionEnvironment({
        ...complete(),
        OPENAI_API_KEY: randomBytes(32).toString('hex'),
        LLM_MAIN_MODEL: 'selected-main',
        LLM_CHEAP_MODEL: 'selected-cheap',
      }),
    ).toThrow(/OPENAI_BASE_URL/)
  })
  it('requires both authentication headers for a Modal direct endpoint', () => {
    const source = {
      ...complete(),
      OPENAI_API_KEY: randomBytes(32).toString('hex'),
      OPENAI_BASE_URL: 'https://selected-endpoint.modal.direct/v1',
      LLM_MAIN_MODEL: 'selected-main',
      LLM_CHEAP_MODEL: 'selected-cheap',
    }
    expect(() => validateProductionEnvironment(source)).toThrow(
      /MODAL_PROXY_TOKEN_ID, MODAL_PROXY_TOKEN_SECRET/,
    )
    expect(() =>
      validateProductionEnvironment({
        ...source,
        MODAL_PROXY_TOKEN_ID: randomBytes(32).toString('hex'),
        MODAL_PROXY_TOKEN_SECRET: randomBytes(32).toString('hex'),
      }),
    ).not.toThrow()
  })
  it('fails for each required deployment variable, naming the variable without revealing values', () => {
    const source: Record<string, string> = complete()
    for (const key of Object.keys(source)) {
      const candidate = { ...source }
      delete candidate[key]
      expect(() => validateProductionEnvironment(candidate), key).toThrow(new RegExp(key))
    }
  })
  it.each([
    'http://localhost:3100',
    'https://shop.countersign.test/',
    'https://attacker.test/path',
    'https://user:private@shop.test',
  ])('refuses an unsafe production origin %s', (PUBLIC_BASE_URL) => {
    expect(() => validateProductionEnvironment({ ...complete(), PUBLIC_BASE_URL })).toThrow(
      /PUBLIC_BASE_URL/,
    )
  })
  it('requires explicit real model selection whenever provider credentials are configured', () => {
    const source = {
      ...complete(),
      OPENAI_API_KEY: randomBytes(32).toString('hex'),
      OPENAI_BASE_URL: 'https://api.openai.com/v1',
    }
    expect(() => validateProductionEnvironment(source)).toThrow(/LLM_MAIN_MODEL, LLM_CHEAP_MODEL/)
    expect(() =>
      validateProductionEnvironment({
        ...source,
        LLM_MAIN_MODEL: 'selected-main',
        LLM_CHEAP_MODEL: 'selected-cheap',
      }),
    ).not.toThrow()
  })
  it('refuses malformed private signing keys without echoing their contents', () => {
    const GATE_SIGNING_KEY = 'private-value-that-must-not-be-printed'
    try {
      validateProductionEnvironment({ ...complete(), GATE_SIGNING_KEY })
      throw new Error('accepted')
    } catch (error) {
      expect(error).toMatchObject({ code: 'CS_VALIDATION' })
      expect((error as { message: string }).message).not.toContain(GATE_SIGNING_KEY)
    }
  })
})
