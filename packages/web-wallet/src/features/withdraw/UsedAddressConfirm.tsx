/**
 * The question a fresh-address destination asks when the address does not look fresh. Neither
 * signal is a verdict — a history this browser never saw leaves no trace here — so this confirms
 * rather than refuses, and names which check tripped so the answer is an informed one.
 */
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"

export function UsedAddressConfirm({
  withdrawnBefore,
  holdsEth,
  onCancel,
  onConfirm,
}: {
  withdrawnBefore: boolean
  holdsEth: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <Modal
      variant="create"
      label="This address is not new"
      className="ww-sheet ww-usedaddr"
      role="alertdialog"
      onClose={onCancel}
    >
      <h2 className="ww-usedaddr__title">This address is not new</h2>
      <ul className="ww-usedaddr__reasons">
        {withdrawnBefore && (
          <li>
            You have withdrawn here before, so the two withdrawals can be linked. This only covers
            withdrawals made in this browser.
          </li>
        )}
        {holdsEth && <li>It already holds ETH on Ethereum, so it is a wallet already in use.</li>}
      </ul>
      <p className="ww-usedaddr__note">
        Funding a fresh address is what keeps this withdrawal unlinked from the rest of your
        activity. You can still send here.
      </p>
      <PrimaryGradientButton
        title="Withdraw anyway"
        onClick={onConfirm}
        style={{ width: "100%", height: 48 }}
      />
      <button type="button" className="zkm-btn-reset ww-pay__cancel" onClick={onCancel}>
        Use a different address
      </button>
    </Modal>
  )
}
