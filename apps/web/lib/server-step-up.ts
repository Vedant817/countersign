import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser'
import { csError, err, ok, type CsError, type Result, type UserId } from '@countersign/core'
import type { StepUpProof } from './webauthn-server'

/** The server binds its random challenge to the sealed mandate, not to client-chosen signing bytes. */
export async function serverStepUp(
  _userId: UserId,
  _signingInput: string,
  context: { pending: string; prepareId: string },
): Promise<Result<StepUpProof | null, CsError>> {
  async function post(path: string, body: unknown) {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!response.ok)
      throw new Error('The server refused passkey confirmation. Please start again.')
    return response
  }
  try {
    let ceremony = (await (await post('/api/webauthn/options', context)).json()) as {
      kind: string
      challengeId: string
      options: PublicKeyCredentialCreationOptionsJSON | PublicKeyCredentialRequestOptionsJSON
    }
    if (ceremony.kind === 'registration') {
      const credential = await startRegistration({
        optionsJSON: ceremony.options as PublicKeyCredentialCreationOptionsJSON,
      })
      await post('/api/webauthn/register', {
        ...context,
        challengeId: ceremony.challengeId,
        credential,
      })
      ceremony = (await (await post('/api/webauthn/options', context)).json()) as typeof ceremony
    }
    if (ceremony.kind !== 'authentication') throw new Error('Passkey enrollment did not complete.')
    const assertion = await startAuthentication({
      optionsJSON: ceremony.options as PublicKeyCredentialRequestOptionsJSON,
    })
    return ok({ challengeId: ceremony.challengeId, assertion })
  } catch (cause) {
    if (cause instanceof Error && (cause.name === 'NotAllowedError' || cause.name === 'AbortError'))
      return ok(null)
    return err(csError('CS_FORBIDDEN', 'Passkey confirmation failed. Please start again.'))
  }
}
