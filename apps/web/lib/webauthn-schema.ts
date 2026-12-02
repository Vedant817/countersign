import { z } from 'zod'

const encoded = z
  .string()
  .min(1)
  .max(32768)
  .regex(/^[A-Za-z0-9_-]+$/u)
export const assertionSchema = z.object({
  id: encoded,
  rawId: encoded,
  type: z.literal('public-key'),
  response: z.object({
    clientDataJSON: encoded,
    authenticatorData: encoded,
    signature: encoded,
    userHandle: encoded.optional(),
  }),
  clientExtensionResults: z.object({}),
})
export const stepUpProofSchema = z.object({
  challengeId: z.string().uuid(),
  assertion: assertionSchema,
})
export const ceremonySchema = z.object({
  pending: z.string().min(1).max(8192),
  prepareId: z.string().min(1).max(256),
})
export const enrollmentSchema = ceremonySchema.extend({
  challengeId: z.string().uuid(),
  credential: z.object({
    id: encoded,
    rawId: encoded,
    type: z.literal('public-key'),
    response: z.object({ clientDataJSON: encoded, attestationObject: encoded }),
    clientExtensionResults: z.object({}),
  }),
})
