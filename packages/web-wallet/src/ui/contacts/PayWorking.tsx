import { useState, type ReactNode } from "react"
import { IconLoader } from "@obsidion/web-ds"
import { StageNote } from "../parts/flow/StageNote/StageNote"
import copy from "@obsidion/wallet-features/contacts/PayWorking.copy"

/**
 * What the user waits on until the passkey ceremony ends and the flow hands off to the bell; a flow
 * that holds the page until its transaction is sent also waits on the proof.
 */
export type PayWorkingBeat = "preparing" | "signing" | "proving"

/**
 * The sheet that asks for the passkey: a loader around the key, the title and `description`, then a
 * banner that says the passkey comes next while the flow prepares, and asks to confirm with it
 * while its prompt is up. `title` says what the flow does; `note` replaces the asking words, and
 * `null` drops the banner for a flow with no passkey. `hint`
 * is advice for the passkey prompt, under the banner. The top notice, not the sheet, says to keep
 * the tab open.
 *
 * `onCancel` is for a long run that asks before it stops; it shows only on the first beat, and a
 * sheet that offered it keeps the button's space, so withdrawing it does not move the sheet.
 */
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
  const banner =
    proving || note === null
      ? undefined
      : beat === "preparing"
      ? copy.preparing
      : note ?? copy.passkey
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
