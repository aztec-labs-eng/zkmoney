import { GradientSpinner } from "@obsidion/web-ds"

/**
 * What the user is waiting on. Every flow hands off to the notification bar when the passkey
 * ceremony ends, so these are the only beats a sheet ever shows; the proof runs behind the row.
 */
export type PayWorkingBeat = "preparing" | "signing"

const LABEL: Record<PayWorkingBeat, string> = {
  preparing: "Preparing transaction…",
  signing: "Confirm with passkey…",
}

/**
 * `onCancel` is offered only while the caller can still honour it. `cancelling` shows a cancel the
 * flow has accepted and not yet settled. Without `cancelWhileSigning`, past the first beat the
 * passkey sheet's own dismiss is the way out.
 */
export function PayWorking({
  beat,
  onCancel,
  cancelling = false,
  cancelWhileSigning = false,
}: {
  beat: PayWorkingBeat
  onCancel?: () => void
  cancelling?: boolean
  cancelWhileSigning?: boolean
}) {
  return (
    <div className="ww-pay__working">
      <GradientSpinner size={32} />
      <span className="ww-pay__stage">{LABEL[beat]}</span>
      <button
        type="button"
        className="zkm-btn-reset ww-pay__cancel"
        disabled={!onCancel || cancelling || (beat !== "preparing" && !cancelWhileSigning)}
        onClick={onCancel}
      >
        {cancelling ? "Cancelling…" : "Cancel"}
      </button>
      <span className="ww-pay__warn">
        Don't close this screen,
        <br />
        your transaction may be lost
      </span>
    </div>
  )
}
