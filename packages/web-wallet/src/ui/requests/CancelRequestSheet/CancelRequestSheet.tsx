import { PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/requests/CancelRequestSheet/CancelRequestSheet.copy"
import { Modal } from "../../parts/Modal"
import styles from "./CancelRequestSheet.module.css"

/** The one sheet that confirms cancelling a request: a link, a split's or a single payer's, or one sent to a tag. */
export function CancelRequestSheet({
  warning,
  busy,
  failure,
  gone = false,
  step,
  onCancel,
  onClose,
}: {
  /** What cancelling does to this link. */
  warning?: string
  busy: boolean
  /** Why the last cancel failed, in words. */
  failure?: string
  /** The request was paid or cancelled while the sheet was open, so there is nothing to cancel. */
  gone?: boolean
  /** The sheet's step inside a `ModalSteps`. */
  step?: string
  onCancel: () => void
  onClose: () => void
}) {
  return (
    <Modal variant="bare" label={copy.title} step={step} onClose={onClose}>
      <div className={styles.head}>
        <span className="zkm-type-title-sm">{copy.title}</span>
        <TopNavIconButton variant="sheet" icon="x" ariaLabel={copy.close} onClick={onClose} />
      </div>
      <div className={styles.body}>
        {(gone || warning) && <p className={styles.text}>{gone ? copy.gone : warning}</p>}
        {failure && <span className="ww-receive__error">{failure}</span>}
        {gone ? (
          <PrimaryGradientButton title={copy.close} buttonStyle="secondary" onClick={onClose} />
        ) : (
          <div className="zkm-btn-pair">
            <PrimaryGradientButton
              title={copy.keep}
              buttonStyle="secondary"
              isDisabled={busy}
              onClick={onClose}
            />
            <PrimaryGradientButton
              title={copy.cancel}
              buttonStyle="danger"
              isLoading={busy}
              onClick={onCancel}
            />
          </div>
        )}
      </div>
    </Modal>
  )
}
