import { ConfirmationSheetDetailRow, PrimaryGradientButton } from "@obsidion/web-ds"
import { usd } from "../../ui/format"

export function PayConfirmForm({
  title,
  amount,
  note,
  ready,
  overspent,
  isSend,
  onConfirm,
}: {
  title: string
  amount: number
  note: string
  ready: boolean
  overspent: boolean
  isSend: boolean
  onConfirm: () => void
}) {
  return (
    <div className="ww-pay__form">
      <div className="ww-pay__summary">
        <ConfirmationSheetDetailRow label="Type" value={title} />
        <ConfirmationSheetDetailRow label="Amount" value={usd(amount)} />
        {note.trim() && <ConfirmationSheetDetailRow label="Note" value={note.trim()} />}
      </div>
      {/* Reachable when the balance lands after Continue — the CTA is dead without this. */}
      {overspent && <span className="ww-pay__error">Balance not enough</span>}
      <PrimaryGradientButton
        title={ready ? `Confirm & ${isSend ? "send" : "request"}` : "Connecting…"}
        isDisabled={!ready || overspent}
        onClick={onConfirm}
      />
    </div>
  )
}
