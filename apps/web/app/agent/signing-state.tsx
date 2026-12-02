import Link from 'next/link'

export function SigningState({ hasWallet, hasDevice }: { hasWallet: boolean; hasDevice: boolean }) {
  if (!hasWallet)
    return (
      <p role="status" data-testid="no-wallet" className="mt-4 text-sm text-ink-soft">
        No saved PayPal payment method.{' '}
        <Link href="/wallet?next=/agent" className="underline underline-offset-4">
          Save a PayPal payment method
        </Link>{' '}
        to create a mandate, then return here.
      </p>
    )
  if (!hasDevice)
    return (
      <p role="status" data-testid="no-device" className="mt-4 text-sm text-ink-soft">
        No signing key in this browser. Enrol this device to create a key and prepare your mandate.
        Your mandate is signed in this browser; the private key stays here.
      </p>
    )
  return (
    <p className="mt-4 text-sm text-ink-soft">
      Your mandate is signed in this browser. Confirm with your passkey before signing.
    </p>
  )
}
