import { PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/splits/SplitScreen/SplitScreen.copy"
import { Modal } from "../../parts/Modal"
import styles from "./CancelSplitModal.module.css"

/** Cancel a split: nobody can pay it once the cancel publishes. */
export function CancelSplitModal({
  busy,
  failure,
  onCancel,
  onClose,
}: {
  busy: boolean
  /** Why the last cancel failed, in words. */
  failure?: string
  onCancel: () => void
  onClose: () => void
}) {
  return (
    <Modal variant="bare" label={copy.cancelTitle} onClose={onClose}>
      <div className={styles.head}>
        <span className="zkm-type-title-sm">{copy.cancelTitle}</span>
        <TopNavIconButton variant="sheet" icon="x" ariaLabel={copy.close} onClick={onClose} />
      </div>
      <div className={styles.body}>
        <p className={styles.text}>{copy.cancelWarning}</p>
        {failure && <span className="ww-receive__error">{failure}</span>}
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
      </div>
    </Modal>
  )
}
