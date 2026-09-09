import type { ReactNode } from "react"
import { PrimaryGradientButton } from "@obsidion/web-ds"

type Row = { title: string; retry: boolean }

/** One row per refusal, keyed by the error's stable name; the error's own message is the body. */
const ROWS: Record<string, Row> = {
  PhoneRequiredError: { title: "Use your phone", retry: true },
  LocalPasskeyRequiredError: { title: "Use this phone's own passkey", retry: true },
  DeviceBoundPasskeyError: { title: "This passkey can't be backed up", retry: true },
  NoPrfError: { title: "Try a different passkey manager", retry: true },
  SingleSaltProviderError: { title: "Try a different passkey manager", retry: true },
  UnsupportedProviderError: { title: "That passkey manager isn't supported", retry: true },
  PhoneUnreachableError: { title: "This browser can't reach your phone", retry: true },
  NoWalletForPasskeyError: { title: "No wallet for this passkey", retry: true },
  PasskeyMismatchError: { title: "This passkey opens a different account", retry: true },
  RotatedCredentialError: { title: "This passkey's key changed", retry: false },
  AmbiguousPasskeyError: { title: "Contact support", retry: false },
}

const FALLBACK: Row = { title: "Couldn't use this passkey", retry: true }

/** What a screen keeps of a refusal: the error's stable name and its own words. */
export type RefusalState = { name: string; message: string }

export function refusalFor(error: { name: string }): Row {
  return ROWS[error.name] ?? FALLBACK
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
        {error.message}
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
