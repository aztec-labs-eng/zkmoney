import { PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { Modal } from "../Modal"
import copy from "./CancelRequestSheet.copy"
import styles from "./CancelRequestSheet.module.css"

export function CancelRequestSheet({
  busy,
  failure,
  gone = false,
  step,
  onCancel,
  onClose,
}: {
  busy: boolean
  failure?: string
  gone?: boolean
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
        <p className={styles.text}>{gone ? copy.gone : copy.warning}</p>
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
