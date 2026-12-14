import { IconCircle, RowChevron, SettingsRow, TopNavIconButton } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/payDetails/PayWaysEditor/PayWaysEditor.copy"
import { Modal } from "../../parts/Modal"
import styles from "./AddWayModal.module.css"

/** What kind of way to pay to add: a bank account, or something else, which opens on the apps. */
export function AddWayModal({
  onBank,
  onOther,
  onClose,
}: {
  onBank: () => void
  onOther: () => void
  onClose: () => void
}) {
  return (
    <Modal variant="bare" label={copy.addWay} onClose={onClose}>
      <div className={styles.head}>
        <span className="zkm-type-title-sm">{copy.addWay}</span>
        <TopNavIconButton variant="sheet" icon="x" ariaLabel={copy.close} onClick={onClose} />
      </div>
      <div className="ww-contacts__group ww-lined-list">
        <SettingsRow
          leading={<IconCircle name="bank" size={40} glyphSize={20} square />}
          label={copy.bank}
          labelSize={16}
          trailing={<RowChevron />}
          className="zkm-hover"
          onClick={onBank}
        />
        <SettingsRow
          leading={<IconCircle name="plus" size={40} glyphSize={20} square />}
          label={copy.somethingElse}
          labelSize={16}
          trailing={<RowChevron />}
          className="zkm-hover"
          onClick={onOther}
        />
      </div>
    </Modal>
  )
}
