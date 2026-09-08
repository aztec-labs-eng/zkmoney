import type { ReactNode } from "react"
import {
  type RefusalRow,
  type RefusalState,
  refusalFor as sharedRefusalFor,
} from "@obsidion/passkey-web"
import { PrimaryGradientButton } from "@obsidion/web-ds"

export type { RefusalState }

/**
 * The name the sign-in screen keys a signup that is still waiting in line. Not an error the
 * ceremony can raise: the passkey worked, and what is missing is a turn.
 */
export const QUEUED_REGISTRATION = "QueuedRegistrationError"

/**
 * The name the sign-in screen keys a waitlist check that could not answer. Distinct from being in
 * the queue: nothing about this account is settled, so the only honest offer is another attempt.
 */
export const ADMISSION_UNAVAILABLE = "AdmissionUnavailableError"

/** The wallet's own refusal beside the shared rows: raised by onboarding, keyed by name like the rest. */
const WALLET_ROWS: Record<string, RefusalRow> = {
  PasskeyMismatchError: { title: "This passkey opens a different account", retry: true },
  // No message: the screen writes it, because the waitlist answer may carry a position.
  [QUEUED_REGISTRATION]: { title: "You're still in line", retry: false },
  [ADMISSION_UNAVAILABLE]: {
    title: "Couldn't check your place in line",
    retry: true,
    message:
      "Your passkey worked and your account is fine — we just couldn't reach the waitlist to see " +
      "whether it is your turn.",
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
