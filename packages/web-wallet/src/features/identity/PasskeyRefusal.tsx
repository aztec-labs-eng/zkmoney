import type { ReactNode } from "react"
import type { SignInRoute } from "@obsidion/core/types"
import {
  type DevicePosture,
  MISMATCH_COPY,
  type PhoneReach,
  ROUTE_LABELS,
  type RefusalRow,
  type RefusalState,
  complementRoutes,
  phoneRouteUsable,
  refusalFor as sharedRefusalFor,
} from "@obsidion/passkey-web"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import type { MismatchVerdict } from "../../platform/auth/WebAlphaAuthService"

export type { RefusalState }

/** This browser holds the account's record and the passkey no longer reproduces it. */
export const STORED_ADDRESS_MISMATCH = "StoredAddressMismatchError"

/**
 * The name the sign-in screen keys a signup that is still waiting in line. Not an error the
 * ceremony can raise: the passkey worked, and what is missing is a turn.
 */
export const QUEUED_REGISTRATION = "QueuedRegistrationError"

/**
 * The name the sign-in screen keys a signup whose turn has come but which was never finished.
 * Nothing is wrong and nothing is waiting — the tag is simply not claimed yet, and a wallet
 * without one has no route that can spend.
 */
export const GRANTED_REGISTRATION = "GrantedRegistrationError"

/**
 * The name the sign-in screen keys a waitlist check that could not answer. Distinct from being in
 * the queue: nothing about this account is settled, so the only honest offer is another attempt.
 */
export const ADMISSION_UNAVAILABLE = "AdmissionUnavailableError"

/**
 * The sign-in prompt closed without a passkey. A deliberate cancel and a sheet that offered
 * nothing look the same to the wallet, so the card names the likely causes and offers the tag.
 */
export const PASSKEY_NOT_OFFERED = "PasskeyNotOfferedError"

/** The tag's account has no readable passkey credential on L1. */
export const NO_PASSKEY_RECORDED = "NoPasskeyRecordedError"

/** The tag's credential was asked for by id and this device did not offer it. */
export const PASSKEY_NOT_ON_DEVICE = "PasskeyNotOnDeviceError"

/** The pinned passkey answered, but nothing it derives is the tag's account. */
export const PASSKEY_KEY_MISMATCH = "PasskeyKeyMismatchError"

/** The pinned passkey derives the tag's account, but no anchor confirmed the record. */
export const REGISTRY_UNANCHORED = "RegistryUnanchoredError"

/** The wallet's own refusals beside the shared rows: raised by onboarding, keyed by name like the rest. */
const WALLET_ROWS: Record<string, RefusalRow> = {
  PasskeyMismatchError: { title: "This passkey opens a different account", retry: true },
  // The screen writes the messages of the by-tag rows: they name the tag and the device.
  [PASSKEY_NOT_OFFERED]: { title: "Your passkey wasn't offered", retry: true },
  [NO_PASSKEY_RECORDED]: { title: "No passkey recorded for this tag", retry: false },
  [PASSKEY_NOT_ON_DEVICE]: { title: "Passkey not on this device", retry: true },
  [PASSKEY_KEY_MISMATCH]: { title: "This passkey doesn't open this tag", retry: false },
  [REGISTRY_UNANCHORED]: { title: "Couldn't confirm this tag's record", retry: true },
  // No message: the screen writes it, because the waitlist answer may carry a position.
  [QUEUED_REGISTRATION]: { title: "You're still in line", retry: false },
  [GRANTED_REGISTRATION]: {
    title: "You're through the queue",
    retry: false,
    message:
      "Your turn came up and your tag is held for you. Pick it back up below to finish signing " +
      "up — a wallet needs its tag before it can send or deposit.",
  },
  [ADMISSION_UNAVAILABLE]: {
    title: "Couldn't check your place in line",
    retry: true,
    message:
      "Your passkey worked and your account is fine — we just couldn't reach the waitlist to see " +
      "whether it is your turn.",
  },
}

export function refusalFor(error: { name: string }, verdict?: MismatchVerdict): RefusalRow {
  if (error.name === STORED_ADDRESS_MISMATCH && verdict) return MISMATCH_COPY[verdict]
  return sharedRefusalFor(error, WALLET_ROWS)
}

export type PromptCause = { title: string; detail: string }

/**
 * The likely reasons a passkey prompt offered nothing, with the action each implies, most likely
 * first. The wallet cannot tell them apart; only the "browser can't see it" line depends on the
 * device, since the answer on a phone is Safari and on a laptop the phone scanning the code.
 */
export function promptCauses(posture: DevicePosture): PromptCause[] {
  return [
    {
      title: "It hasn't synced yet",
      detail:
        "A passkey made minutes ago on another device can take a few minutes to arrive. Wait, then try again.",
    },
    {
      title: "This browser can't see it",
      detail:
        posture === "phone"
          ? "If it shows in your Passwords app, open zk.money in Safari on this phone."
          : "Make sure the phone that holds the passkey is the one scanning the code.",
    },
    {
      title: "It's a different tag",
      detail: "Check the spelling, or sign in on the device you registered on.",
    },
  ]
}

/**
 * A policy refusal, rendered in place: title, the reason in plain words, a retry where one can
 * help, and whatever exits the surface offers. `reason` is the error's name for tests and analytics.
 * `causes` are the likely reasons, under one heading, where the wallet cannot tell them apart.
 * `primary` takes the gradient button, and the retry becomes a pill beside the exits.
 */
export function PasskeyRefusal({
  error,
  onRetry,
  busy = false,
  causes,
  primary,
  exits,
  verdict,
  tried,
  reach = "unknown",
  onRoute,
  testId = "passkey-refused",
  retryTestId = "passkey-retry",
}: {
  error: RefusalState
  onRetry?: () => void
  busy?: boolean
  causes?: readonly PromptCause[]
  primary?: { title: string; onClick: () => void; testId?: string }
  exits?: ReactNode
  /** For a record mismatch, which verdict picks the copy and whether "try again" is offered. */
  verdict?: MismatchVerdict
  /** The route just tried, so the card can offer the other two. */
  tried?: SignInRoute
  /** What the browser said about reaching a phone, to disable that route button. */
  reach?: PhoneReach
  /** Re-run the sign-in on another route (laptop only); absent on a phone. */
  onRoute?: (route: SignInRoute) => void
  testId?: string
  retryTestId?: string
}) {
  const row = refusalFor(error, verdict)
  const canRetry = !!(row.retry && onRetry)
  // The other devices to offer. A blind miss keeps every route; only a certain wrong key here drops
  // "try again" for this computer, which the row's own `retry: false` already does.
  const otherRoutes = onRoute && tried ? complementRoutes(tried) : []
  return (
    <div className="ww-invite-spinner" data-testid={testId} data-reason={error.name}>
      <h2 className="ww-passkey-refusal__title">{row.title}</h2>
      <p role="alert" className="ww-paylink-summary__caption">
        {row.message ?? error.message}
      </p>
      {causes && (
        <section className="ww-passkey-causes" data-testid="passkey-causes">
          <h3 className="ww-passkey-causes__heading">What could have gone wrong?</h3>
          <ul className="ww-passkey-causes__list">
            {causes.map((cause) => (
              <li key={cause.title}>
                <strong className="ww-passkey-causes__title">{cause.title}</strong>
                <span className="ww-passkey-causes__detail">{cause.detail}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {primary ? (
        <PrimaryGradientButton
          title={primary.title}
          testId={primary.testId}
          isLoading={busy}
          onClick={primary.onClick}
        />
      ) : (
        canRetry && (
          <PrimaryGradientButton
            title="Try again"
            testId={retryTestId}
            isLoading={busy}
            onClick={onRetry}
          />
        )
      )}
      {primary && canRetry && (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-invite-pill"
          data-testid={retryTestId}
          disabled={busy}
          onClick={onRetry}
        >
          Try again
        </button>
      )}
      {otherRoutes.map((route) => {
        const disabled = busy || (route === "phone" && !phoneRouteUsable(reach))
        return (
          <button
            key={route}
            type="button"
            className="zkm-btn-reset zkm-pressable ww-invite-pill"
            data-testid={`refusal-route-${route}`}
            disabled={disabled}
            onClick={() => onRoute?.(route)}
          >
            {ROUTE_LABELS[route]}
          </button>
        )
      })}
      {exits}
    </div>
  )
}
