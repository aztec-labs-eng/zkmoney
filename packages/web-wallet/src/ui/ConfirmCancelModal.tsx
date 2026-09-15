import type { ReactNode } from "react"
import { Modal } from "./Modal"

/** The confirm sheet for cancelling something already under way. */
export function ConfirmCancelModal({
  title,
  body,
  confirmLabel,
  busy = false,
  busyLabel = "Cancelling…",
  art,
  onConfirm,
  onClose,
}: {
  title: string
  body?: string
  confirmLabel: string
  busy?: boolean
  busyLabel?: string
  art?: ReactNode
  onConfirm: () => void
  onClose: () => void
}) {
  return (
    <Modal variant="create" label={title} onClose={onClose}>
      <div className="ww-create-modal__body">
        <div className="ww-cancel-confirm">
          {art}
          <span className="ww-cancel-confirm__title">{title}</span>
          {body && <span className="ww-cancel-confirm__sub">{body}</span>}
        </div>
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-danger-btn"
          disabled={busy}
          onClick={onConfirm}
        >
          {busy ? busyLabel : confirmLabel}
        </button>
      </div>
    </Modal>
  )
}
