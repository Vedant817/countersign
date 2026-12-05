'use client'

import { useId } from 'react'
import {
  PasswordInput,
  PasswordInputControl,
  PasswordInputToggle,
} from '@ui-sdk/react/password-input'
import { FIELD_CLASS } from './credential-form'

/** One labelled, form-native password control for buyer and merchant accounts. */
export function PasswordField({ newPassword = false }: { readonly newPassword?: boolean }) {
  const id = useId()
  const hintId = `${id}-hint`

  return (
    <div className="flex flex-col gap-1 text-sm">
      <label htmlFor={id}>Password</label>
      <PasswordInput
        name="password"
        autoComplete={newPassword ? 'new-password' : 'current-password'}
        required
        className="flex items-center gap-2"
      >
        <PasswordInputControl
          id={id}
          minLength={newPassword ? 10 : undefined}
          aria-describedby={newPassword ? hintId : undefined}
          className={`${FIELD_CLASS} min-w-0 flex-1`}
        />
        <PasswordInputToggle
          aria-label="Show password"
          className="min-h-11 rounded-card border border-rule px-3 font-medium text-ink-soft hover:bg-paper"
        >
          {(state) => (state.visible ? 'Hide' : 'Show')}
        </PasswordInputToggle>
      </PasswordInput>
      {newPassword ? (
        <p id={hintId} className="text-xs text-ink-soft">
          At least 10 characters.
        </p>
      ) : null}
    </div>
  )
}
