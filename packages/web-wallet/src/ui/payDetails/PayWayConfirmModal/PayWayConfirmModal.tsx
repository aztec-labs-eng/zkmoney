import { PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/payDetails/PayWaysEditor/PayWaysEditor.copy"
import { Modal } from "../../parts/Modal"
import styles from "./PayWayConfirmModal.module.css"

/** A question about a change to a way to pay, with its two answers side by side. */
export function PayWayConfirmModal({
  title,
  body,
  secondary,
  primary,
  danger = false,
  stacked = false,
  busy,
  failure,
  onSecondary,
  onPrimary,
  onClose,
}: {
  title: string
  body: string
  secondary: string
  primary: string
  /** The primary answer removes something. */
  danger?: boolean
  /** The primary answer sits above the secondary, for a label too long to share a row. */
  stacked?: boolean
  busy: boolean
  /** Why the last try failed, in words. */
  failure?: string
  onSecondary: () => void
  onPrimary: () => void
  onClose: () => void
}) {
  return (
    <Modal variant="bare" label={title} onClose={onClose}>
      <div className={styles.head}>
        <span className="zkm-type-title-sm">{title}</span>
        <TopNavIconButton icon="x" ariaLabel={copy.close} onClick={onClose} />
      </div>
      <div className={styles.body}>
        <p className={styles.text}>{body}</p>
        {failure && <span className="ww-receive__error">{failure}</span>}
        <div className={stacked ? `${styles.actions} ${styles.stacked}` : styles.actions}>
          <PrimaryGradientButton
            title={secondary}
            buttonStyle="secondary"
            isDisabled={busy}
            onClick={onSecondary}
          />
          <PrimaryGradientButton
            title={primary}
            buttonStyle={danger ? "danger" : undefined}
            isLoading={busy}
            onClick={onPrimary}
          />
        </div>
      </div>
    </Modal>
  )
}
