import { GradientSpinner } from "@obsidion/web-ds"
import type { PayStage } from "./contactPay"

/**
 * What the user is waiting on. `preparing` and `signing` are the beats a flow needs them present
 * for; `proving` / `submitting` follow only in a flow that stays on screen through the proof
 * (paylink creation). Send and withdraw hand off to the notification bar at the end of `signing`
 * and never render the last two.
 */
export type PayWorkingBeat = "preparing" | "signing" | "proving" | "submitting"

/** Map the rail's stages onto beats, for a flow that does not track the signing ceremony. */
export const BEAT_FOR_STAGE: Record<PayStage, PayWorkingBeat> = {
  resolving: "preparing",
  proving: "proving",
  submitting: "submitting",
}

// ponytail: the rail only reports stages, not proof %; beat → fixed bar fill until it does.
const VIEW: Record<PayWorkingBeat, { label: string; percent?: number }> = {
  preparing: { label: "Preparing transaction…" },
  signing: { label: "Confirm with passkey…" },
  proving: { label: "Keeping transaction private…", percent: 50 },
  submitting: { label: "Submitting to the network…", percent: 90 },
}

export function PayWorking({ beat, onCancel }: { beat: PayWorkingBeat; onCancel: () => void }) {
  const view = VIEW[beat]
  return (
    <div className="ww-pay__working">
      {view.percent === undefined ? (
        <GradientSpinner size={32} />
      ) : (
        <span className="ww-pay__percent">{view.percent}%</span>
      )}
      <span className="ww-pay__stage">{view.label}</span>
      {view.percent !== undefined && (
        <div className="ww-pay__bar">
          <span style={{ width: `${view.percent}%` }} />
        </div>
      )}
      {/* Only the first beat can still be called off — past it the rail has nothing left to check,
          and the passkey sheet's own dismiss is the way out. */}
      <button
        type="button"
        className="zkm-btn-reset ww-pay__cancel"
        disabled={beat !== "preparing"}
        onClick={onCancel}
      >
        Cancel
      </button>
      <span className="ww-pay__warn">
        Don't close this screen,
        <br />
        your transaction may be lost
      </span>
    </div>
  )
}
