import {
  currentDevicePosture,
  IN_APP_BROWSER_REFUSAL,
  IN_APP_BROWSER_ROWS,
  PHONE_HELP_COPY,
  REFUSAL_ROWS,
  currentOpenInBrowserHref,
  refusalFor as sharedRefusalFor,
  type RefusalRow,
  type RefusalState,
} from "@obsidion/passkey-web"
import { currentBrowserEscapeUrl } from "../lib/browserEscapeUrl"
import { GlassPill, GradientButton } from "./Chrome"
import { LeftoverPasskeyLine } from "./LeftoverPasskeyLine"
import { OpenInBrowser } from "./OpenInBrowser"
import { ReportErrorLink } from "./ReportError"

export type { RefusalState }

export const UNSUPPORTED_ALGORITHM_REFUSAL = "UnsupportedAlgorithmError"

/** A phone's passkey request refused faster than a person can close a sheet: none was shown. */
export const INSTANT_CLOSE_REFUSAL = "InstantClose"

/** The follow-up prompt was closed after the first one saved a passkey. */
export const FOLLOW_UP_CLOSED_REFUSAL = "FollowUpClosed"

/**
 * The campaign's own refusal rows beside the shared ones: a wallet-created passkey the campaign has
 * never seen is refused here with copy that points at creating an account, not the wallet's "no
 * wallet" wording (there is no wallet step on this origin yet).
 */
const CAMPAIGN_ROWS: Record<string, RefusalRow> = {
  NoWalletForPasskeyError: {
    title: "No campaign account for this passkey",
    retry: true,
    message:
      "No campaign account was found for this passkey. Create an account to reserve a tag, or " +
      "open zk.money on the device you signed up on.",
  },
  NotSupportedError: IN_APP_BROWSER_ROWS.NotSupportedError!,
  ExtensionError: {
    title: "Your password manager couldn't finish",
    retry: true,
    message:
      "A password manager's browser extension took over the passkey request and couldn't finish " +
      "it. Turn off the extension's passkey option for this site so your browser can offer " +
      "another passkey manager, then try again.",
  },
  NoPrfError: {
    ...REFUSAL_ROWS.NoPrfError!,
    message:
      "This passkey didn't return the key the wallet needs. Select Try again, then use a security " +
      "key or choose a different passkey manager in your browser's prompt. On a computer, you can " +
      "also open this page in your phone's browser and sign up there.",
  },
  [UNSUPPORTED_ALGORITHM_REFUSAL]: {
    title: "This passkey can't protect a wallet",
    retry: true,
    message:
      "Your passkey manager made a type of key that the wallet can't use. Update your browser, then " +
      "select Try again and save the passkey in Google Password Manager, iCloud Keychain or " +
      "1Password.",
  },
  [INSTANT_CLOSE_REFUSAL]: {
    title: "This browser couldn't open a passkey",
    retry: true,
    message:
      "The passkey prompt closed as soon as it opened. If you opened this link inside another app, " +
      "open it in Safari or Chrome instead. Otherwise, check that iCloud Keychain or your passkey " +
      "manager is turned on, and that your phone is up to date.",
  },
  [FOLLOW_UP_CLOSED_REFUSAL]: {
    title: "The passkey prompt was closed",
    retry: true,
    message: "The second prompt closed before the sign-up finished. Select Try again to continue.",
  },
}

const LAPTOP_ROWS: Record<string, RefusalRow> = {
  DeviceBoundPasskeyError: {
    ...REFUSAL_ROWS.DeviceBoundPasskeyError!,
    message:
      "This passkey can't be backed up, so it can't protect an account. Select Try again, choose " +
      "your browser's option for a phone or another device, and scan the QR code. Save the passkey " +
      "in a passkey manager that syncs on that phone, such as iCloud Keychain or Google Password " +
      "Manager. Or use your security key. If a password manager on this computer offers to save " +
      "the passkey, decline it.",
  },
}

export function refusalFor(error: { name: string }): RefusalRow {
  const laptopRow = currentDevicePosture() === "laptop" ? LAPTOP_ROWS[error.name] : undefined
  return laptopRow ?? sharedRefusalFor(error, CAMPAIGN_ROWS)
}

/**
 * A laptop sign-up's refusals that signing up on the phone gets past: this computer answered, the
 * browser can't reach a phone or use passkeys here, the passkey can't be backed up or gave no key
 * material, or the key is not a supported one. An unsupported manager is not among them: the phone
 * would offer it again.
 */
const PHONE_FIXES: ReadonlySet<string> = new Set([
  "PhoneRequiredError",
  "PhoneUnreachableError",
  "DeviceBoundPasskeyError",
  "NoPrfError",
  "RelatedOriginPasskeyError",
])

export function phoneFixes(error: { name: string; kind?: unknown }): boolean {
  if (error.name === "UnsupportedProviderError") return error.kind === "security-key"
  return PHONE_FIXES.has(error.name)
}

/**
 * A policy refusal rendered in the result sheet: the title, the reason in plain words, the cleanup
 * line when the error said a passkey was written, a retry where one can help, and always a Back to
 * name entry (a non-retryable row would otherwise dead-end on the report link). With `onPhoneLink`
 * the phone link is offered too: beside the retry, or as the main button where there is none.
 */
export function PasskeyRefusal({
  error,
  onRetry,
  onBack,
  onPhoneLink,
  busy = false,
  cause,
  leftover = false,
}: {
  error: RefusalState
  onRetry: () => void
  onBack: () => void
  onPhoneLink?: () => void
  busy?: boolean
  cause?: unknown
  leftover?: boolean
}) {
  // The in-app refusal (raised by the `?refusal=` dev URL) takes the in-app row. A browser the
  // in-app rule matches shows the up-front card in place of this screen, so a way out here is the
  // after-miss card.
  const row = refusalFor(
    error.name === IN_APP_BROWSER_REFUSAL ? { name: "NotSupportedError" } : error,
  )
  const message = row.message ?? error.message
  const escapeUrl = row.openInBrowser ? currentBrowserEscapeUrl() : undefined
  const escapeHref = escapeUrl ? currentOpenInBrowserHref(escapeUrl) : undefined
  const RetryButton = escapeHref ? GlassPill : GradientButton
  const PhoneButton = row.retry ? GlassPill : GradientButton
  const retry = row.retry && (
    <RetryButton onClick={onRetry} disabled={busy}>
      Try again
    </RetryButton>
  )
  const rest = (
    <>
      {onPhoneLink && <PhoneButton onClick={onPhoneLink}>{PHONE_HELP_COPY.phoneLink}</PhoneButton>}
      <GlassPill onClick={onBack}>Back</GlassPill>
    </>
  )
  return (
    <div
      className="lcw-result lcw-result--refusal"
      data-testid="passkey-refused"
      data-reason={error.name}
    >
      <h2>{row.title}</h2>
      <p role="alert">{message}</p>
      {leftover && <LeftoverPasskeyLine />}
      {escapeUrl && escapeHref && (
        <OpenInBrowser href={escapeHref} url={escapeUrl} when="after_miss" />
      )}
      {escapeHref ? (
        <div className="lcw-result__actions">
          {retry}
          {rest}
        </div>
      ) : (
        <>
          {retry}
          {onPhoneLink && row.retry ? <div className="lcw-result__actions">{rest}</div> : rest}
        </>
      )}
      <ReportErrorLink
        context="campaign:reserve"
        title={`Passkey refused: ${error.name}`}
        error={cause ?? message}
      />
    </div>
  )
}
