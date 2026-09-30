import {
  REFUSAL_ROWS,
  refusalFor as sharedRefusalFor,
  type RefusalRow,
  type RefusalState,
} from "@obsidion/passkey-web"
import { GlassPill, GradientButton } from "./Chrome"
import { ReportErrorLink } from "./ReportError"

export type { RefusalState }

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
  NotSupportedError: {
    title: "This browser couldn't use a passkey",
    retry: true,
    message:
      "If you opened this link inside another app, open it in your phone's browser instead. " +
      "Otherwise, check that this phone has a screen lock, update the browser, and try again.",
  },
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
      "also open this page in your phone's browser and sign up there. You can delete the " +
      "passkey this attempt saved from the password manager that holds it.",
  },
  PhoneRequiredError: {
    ...REFUSAL_ROWS.PhoneRequiredError!,
    message:
      "To create your account, use your phone or a security key, not this computer or a password " +
      "manager's browser extension on it. Select Try again. If a password manager on this computer " +
      "offers to save the passkey, decline it. Then choose your browser's option for a phone or " +
      "another device and scan the QR code, or use your security key.",
  },
}

export function refusalFor(error: { name: string }): RefusalRow {
  return sharedRefusalFor(error, CAMPAIGN_ROWS)
}

/**
 * A policy refusal rendered in the result sheet: the title, the reason in plain words, a retry
 * where one can help, and always a Back to name entry (a non-retryable row would otherwise dead-end
 * on the report link).
 */
export function PasskeyRefusal({
  error,
  onRetry,
  onBack,
  busy = false,
  cause,
}: {
  error: RefusalState
  onRetry: () => void
  onBack: () => void
  busy?: boolean
  cause?: unknown
}) {
  const row = refusalFor(error)
  const message = row.message ?? error.message
  return (
    <div className="lcw-result" data-testid="passkey-refused" data-reason={error.name}>
      <h2>{row.title}</h2>
      <p role="alert">{message}</p>
      {row.retry && (
        <GradientButton onClick={onRetry} disabled={busy}>
          Try again
        </GradientButton>
      )}
      <GlassPill onClick={onBack}>Back</GlassPill>
      <ReportErrorLink
        context="campaign:reserve"
        title={`Passkey refused: ${error.name}`}
        error={cause ?? message}
      />
    </div>
  )
}
