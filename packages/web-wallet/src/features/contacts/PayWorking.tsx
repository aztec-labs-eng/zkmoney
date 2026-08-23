import { GradientSpinner } from "@obsidion/web-ds"
import type { PayStage } from "./contactPay"

// ponytail: the rail only reports stages, not proof %; stage → fixed bar fill until it does.
const STAGE_VIEW: Record<PayStage, { label: string; percent: number }> = {
  resolving: { label: "Preparing transaction…", percent: 10 },
  proving: { label: "Keeping transaction private…", percent: 50 },
  submitting: { label: "Submitting to the network…", percent: 90 },
}

export function PayWorking({ stage, onCancel }: { stage: PayStage; onCancel: () => void }) {
  const view = STAGE_VIEW[stage]
  return (
    <div className="ww-pay__working">
      {stage === "resolving" ? (
        <GradientSpinner size={32} />
      ) : (
        <span className="ww-pay__percent">{view.percent}%</span>
      )}
      <span className="ww-pay__stage">{view.label}</span>
      {stage !== "resolving" && (
        <div className="ww-pay__bar">
          <span style={{ width: `${view.percent}%` }} />
        </div>
      )}
      <button
        type="button"
        className="zkm-btn-reset ww-pay__cancel"
        disabled={stage !== "resolving"}
        onClick={onCancel}
      >
        Cancel
      </button>
      <span className="ww-pay__warn">
        Don't close this page,
        <br />
        your transaction may be lost
      </span>
    </div>
  )
}
