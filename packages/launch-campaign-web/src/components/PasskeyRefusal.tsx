import { refusalFor as sharedRefusalFor, type RefusalRow, type RefusalState } from "@obsidion/passkey-web"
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
}: {
  error: RefusalState
  onRetry: () => void
  onBack: () => void
  busy?: boolean
}) {
  const row = refusalFor(error)
  return (
    <div className="lcw-result" data-testid="passkey-refused" data-reason={error.name}>
      <h2>{row.title}</h2>
      <p role="alert">{row.message ?? error.message}</p>
      {row.retry && (
        <GradientButton onClick={onRetry} disabled={busy}>
          Try again
        </GradientButton>
      )}
      <GlassPill onClick={onBack}>Back</GlassPill>
      <ReportErrorLink context="campaign:reserve" title={`Passkey refused: ${error.name}`} error={error.name} />
    </div>
  )
}
