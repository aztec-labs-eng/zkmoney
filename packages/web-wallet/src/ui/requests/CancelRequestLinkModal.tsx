import { useState } from "react"
import { SheetHeader } from "../parts/SheetHeader/SheetHeader"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { useAnalytics } from "../../lib/analytics"
import { actionFailed } from "@obsidion/wallet-features/failureCode"
import { Modal } from "../parts/Modal"
import { cancelRequestById } from "@obsidion/wallet-features/flows/contacts/requestActions"
import { useSession } from "../../session/session"
import copy from "@obsidion/wallet-features/requests/CancelRequestLinkModal/CancelRequestLinkModal.copy"

/**
 * Cancel an unpaid request link. Nothing on chain is revoked: a minted link stays payable until it
 * expires, and a payment to it still lands as a deposit. Only the local row goes.
 */
export function CancelRequestLinkModal({
  requestId,
  onClose,
}: {
  requestId: string
  onClose: () => void
}) {
  const analytics = useAnalytics()
  const session = useSession()
  const [busy, setBusy] = useState(false)
  // The row settled or left the list while this sat open, so there is nothing to cancel.
  const [gone, setGone] = useState(false)

  const cancel = async () => {
    if (busy) return
    setBusy(true)
    try {
      if (await cancelRequestById(session, requestId)) {
        onClose()
        return
      }
      setGone(true)
    } catch (cause) {
      actionFailed(analytics.fireEvent, "request-link:remove", cause)
      session.page.platform.errors.report(cause, "request-link:remove")
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal variant="bare" label={copy.label} onClose={onClose}>
      <SheetHeader title={copy.title} onClose={onClose} closeLabel={copy.close} />
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        {gone ? (
          <>
            <p style={{ color: "var(--text-secondary)", fontSize: 13, lineHeight: 1.5, margin: 0 }}>
              {copy.gone}
            </p>
            <PrimaryGradientButton title={copy.close} buttonStyle="secondary" onClick={onClose} />
          </>
        ) : (
          <>
            <p style={{ color: "var(--text-secondary)", fontSize: 13, lineHeight: 1.5, margin: 0 }}>
              {copy.warning}
            </p>
            <div className="zkm-btn-pair">
              <PrimaryGradientButton
                title={copy.keep}
                buttonStyle="secondary"
                isDisabled={busy}
                onClick={onClose}
              />
              <PrimaryGradientButton
                title={busy ? copy.cancelling : copy.cancel}
                buttonStyle="danger"
                isLoading={busy}
                onClick={() => void cancel()}
              />
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
