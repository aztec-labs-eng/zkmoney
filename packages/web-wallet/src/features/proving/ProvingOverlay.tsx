/**
 * What the user watches while a proof runs. The flows hand off to it as the passkey ceremony ends,
 * so the proof stays visible wherever the user goes next. It offers no dismiss: leaving the page
 * is what loses the transaction, which is the one thing the sheet is there to say.
 */
import { Modal } from "../../ui/Modal"
import { useProvingSession } from "./provingSession"

export function ProvingOverlay() {
  const session = useProvingSession()
  if (!session) return null

  return (
    <Modal
      variant="create"
      label="Proving your transaction"
      className="ww-sheet ww-proving"
      role="alertdialog"
    >
      <span className="ww-proving__percent">{session.percent}%</span>
      <span className="ww-proving__stage">Keeping transaction private…</span>
      <div
        className="ww-proving__track"
        role="progressbar"
        aria-valuenow={session.percent}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className="ww-proving__fill" style={{ width: `${session.percent}%` }} />
      </div>
      {session.onCancel && (
        <button type="button" className="zkm-btn-reset ww-pay__cancel" onClick={session.onCancel}>
          Cancel
        </button>
      )}
      <span className="ww-pay__warn">
        Don't close this page,
        <br />
        your transaction may be lost
      </span>
    </Modal>
  )
}
