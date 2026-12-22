import copy from "@obsidion/wallet-features/payDetails/PayWaysEditor/PayWaysEditor.copy"
import { ChoiceSheet } from "../../parts/ChoiceSheet/ChoiceSheet"
import { Modal } from "../../parts/Modal"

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
      <ChoiceSheet
        title={copy.addWay}
        closeLabel={copy.close}
        onClose={onClose}
        choices={[
          { icon: "bank", label: copy.bank, onClick: onBank },
          { icon: "plus", label: copy.somethingElse, onClick: onOther },
        ]}
      />
    </Modal>
  )
}
