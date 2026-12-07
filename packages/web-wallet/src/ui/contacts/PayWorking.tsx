import { useState, type ReactNode } from "react"
import { GradientSpinner } from "@obsidion/web-ds"
import { StageNote } from "../parts/flow/StageNote/StageNote"
import copy from "@obsidion/wallet-features/contacts/PayWorking.copy"

/**
 * What the user waits on until the passkey ceremony ends and the flow hands off to the bell; a flow
 * that holds the page until its transaction is sent also waits on the proof.
 */
export type PayWorkingBeat = "preparing" | "signing" | "proving"

/**
 * `onCancel` is offered only while the caller can still honor it — each flow checks its cancel flag
 * once, at its first stage boundary — so a caller withholds it once that gate has passed. A card that
 * offered it keeps the button's space, so withdrawing it does not move the card. `label`
 * names what the preparing beat waits on when it is more than the transaction. `title` says what the
 * flow does, in place of each beat's words; `note` is a banner under it. `hint` is advice for the
 * passkey prompt, under the stage. The top notice, not the card, says to keep the tab open.
 */
export function PayWorking({
  beat,
  label,
  title,
  note,
  onCancel,
  hint,
}: {
  beat: PayWorkingBeat
  label?: string
  title?: string
  note?: string
  onCancel?: () => void
  hint?: ReactNode
}) {
  // Past the first beat the passkey sheet's own dismiss is the way out.
  const cancellable = !!onCancel && beat === "preparing"
  const [heldCancel, setHeldCancel] = useState(cancellable)
  if (cancellable && !heldCancel) setHeldCancel(true)
  return (
    <div className="ww-pay__working">
      <GradientSpinner size={32} />
      <span className="ww-pay__stage">
        {title ?? (beat === "preparing" && label ? label : copy.beats[beat])}
      </span>
      {note && <StageNote tone="wait">{note}</StageNote>}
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
