import { GradientSpinner } from "@obsidion/web-ds"
import { useEffect, useState } from "react"
import { PASSKEY_SIGNED_EVENT } from "../../platform/auth/webauthnSigning"
import type { PayStage } from "./contactPay"

const STAGE_LABEL: Record<PayStage, string> = {
  resolving: "Preparing transaction…",
  proving: "Keeping transaction private…",
  submitting: "Submitting to the network…",
}

// ponytail: the rail reports stages, not proof %; fake it with an exponential approach
// (never reaches PROVING_CAP) and let `submitting` snap to 100.
const PROVING_FLOOR = 10
const PROVING_CAP = 95
const PROVING_TAU_MS = 15_000

export function provingPercent(elapsedMs: number): number {
  return Math.round(
    PROVING_FLOOR + (PROVING_CAP - PROVING_FLOOR) * (1 - Math.exp(-elapsedMs / PROVING_TAU_MS)),
  )
}

// The clock starts at the passkey confirmation, not when proving is entered — the prompt can sit
// for as long as the user takes and shouldn't eat into the curve.
function useFakePercent(stage: PayStage): number {
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    if (stage !== "proving") return
    let id: ReturnType<typeof setInterval> | undefined
    const start = () => {
      const t0 = performance.now()
      id = setInterval(() => setElapsed(performance.now() - t0), 100)
    }
    window.addEventListener(PASSKEY_SIGNED_EVENT, start, { once: true })
    return () => {
      window.removeEventListener(PASSKEY_SIGNED_EVENT, start)
      clearInterval(id)
    }
  }, [stage])
  if (stage === "resolving") return PROVING_FLOOR
  if (stage === "submitting") return 100
  return provingPercent(elapsed)
}

export function PayWorking({ stage, onCancel }: { stage: PayStage; onCancel: () => void }) {
  const percent = useFakePercent(stage)
  return (
    <div className="ww-pay__working">
      {stage === "resolving" ? (
        <GradientSpinner size={32} />
      ) : (
        <span className="ww-pay__percent">{percent}%</span>
      )}
      <span className="ww-pay__stage">{STAGE_LABEL[stage]}</span>
      {stage !== "resolving" && (
        <div className="ww-pay__bar">
          <span style={{ width: `${percent}%` }} />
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
