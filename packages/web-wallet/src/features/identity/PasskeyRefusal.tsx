import type { ReactNode } from "react"
import {
  type RefusalRow,
  type RefusalState,
  refusalFor as sharedRefusalFor,
} from "@obsidion/passkey-web"
import { PrimaryGradientButton } from "@obsidion/web-ds"

export type { RefusalState }

/**
 * The name the sign-in screen keys a signup that was never paid for. Not an error the ceremony can
 * raise: the passkey worked, and what is missing is the deposit.
 */
export const UNPAID_REGISTRATION = "UnpaidRegistrationError"

/** The wallet's own refusal beside the shared rows: raised by onboarding, keyed by name like the rest. */
const WALLET_ROWS: Record<string, RefusalRow> = {
  PasskeyMismatchError: { title: "This passkey opens a different account", retry: true },
  [UNPAID_REGISTRATION]: {
    title: "Your tag is reserved, not paid for",
    retry: false,
    message:
      "This passkey signed up, but no deposit has landed for it yet, so there is no wallet to " +
      "open. Pick your tag again to get the address to send to.",
  },
}

export function refusalFor(error: { name: string }): RefusalRow {
  return sharedRefusalFor(error, WALLET_ROWS)
}

/**
 * A policy refusal, rendered in place: title, the reason in plain words, a retry where one can
 * help, and whatever exits the surface offers. `reason` is the error's name for tests and analytics.
 */
export function PasskeyRefusal({
  error,
  onRetry,
  busy = false,
  exits,
  testId = "passkey-refused",
  retryTestId = "passkey-retry",
}: {
  error: RefusalState
  onRetry?: () => void
  busy?: boolean
  exits?: ReactNode
  testId?: string
  retryTestId?: string
}) {
  const row = refusalFor(error)
  return (
    <div className="ww-invite-spinner" data-testid={testId} data-reason={error.name}>
      <h2 className="ww-passkey-refusal__title">{row.title}</h2>
      <p role="alert" className="ww-paylink-summary__caption">
        {row.message ?? error.message}
      </p>
      {row.retry && onRetry && (
        <PrimaryGradientButton
          title="Try again"
          testId={retryTestId}
          isLoading={busy}
          onClick={onRetry}
        />
      )}
      {exits}
    </div>
  )
}
