import { useState, type ReactNode } from "react"
import { IconLoader } from "@obsidion/web-ds"
import { StageNote } from "../parts/flow/StageNote/StageNote"
import copy from "@obsidion/wallet-features/contacts/PayWorking.copy"

export type PayWorkingBeat = "preparing" | "signing" | "proving"

export function PayWorking({
  beat,
  title,
  description,
  note,
  onCancel,
  hint,
}: {
  beat: PayWorkingBeat
  title?: string
  description?: string
  note?: string | null
  onCancel?: () => void
  hint?: ReactNode
}) {
  const cancellable = !!onCancel && beat === "preparing"
  const [heldCancel, setHeldCancel] = useState(cancellable)
  if (cancellable && !heldCancel) setHeldCancel(true)
  const proving = beat === "proving"
  const banner = proving || note === null ? undefined : note ?? copy.passkey
  return (
    <div className="ww-pay__working">
      <div className="ww-pay__status">
        <IconLoader icon={proving ? "lock-shield" : "key"} />
        <div className="ww-pay__status-text">
          <span className="ww-pay__stage">
            {title ?? (proving ? copy.beats.proving : copy.beats.preparing)}
          </span>
          {description && <span className="ww-pay__stage-detail">{description}</span>}
        </div>
      </div>
      {banner && <StageNote tone="wait">{banner}</StageNote>}
      {hint}
      {heldCancel && (
        <button
          type="button"
          className="zkm-btn-reset ww-pay__cancel"
          onClick={onCancel}
          disabled={!cancellable}
          style={cancellable ? undefined : { visibility: "hidden" }}
        >
          {copy.cancel}
        </button>
      )}
    </div>
  )
}
