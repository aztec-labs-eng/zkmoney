import { PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"
import { cancelRequestById } from "../contacts/requestActions"

/**
 * Take an unpaid request link off the list. Nothing on chain is revoked: a minted link stays
 * payable until it expires, and a payment to it still lands as a deposit. Only the local row goes.
 */
export function RemoveRequestLinkModal({ requestId, onClose }: { requestId: string; onClose: () => void }) {
  return (
    <Modal variant="bare" label="Remove request link" onClose={onClose}>
      <div
        style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}
      >
        <span className="zkm-type-title-sm" style={{ color: "var(--text-primary)" }}>
          Remove this request?
        </span>
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <p style={{ color: "var(--text-secondary)", fontSize: 13, lineHeight: 1.5, margin: 0 }}>
          It leaves your list. The link itself stays payable until it expires, and anything paid to it
          still reaches you.
        </p>
        <PrimaryGradientButton
          title="Remove"
          buttonStyle="danger"
          onClick={() => {
            void cancelRequestById(requestId).catch(console.warn)
            onClose()
          }}
        />
        <PrimaryGradientButton title="Keep" buttonStyle="dark" onClick={onClose} />
      </div>
    </Modal>
  )
}
