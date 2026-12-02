import { useState } from "react"
import { PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { useAnalytics } from "../../lib/analytics"
import { failureCode } from "@obsidion/wallet-features/failureCode"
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
      analytics.fireEvent("action_failed", {
        action: "request-link:remove",
        code: failureCode(cause),
      })
      showReportableError(cause, "request-link:remove")
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal variant="bare" label={copy.label} onClose={onClose}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 12,
        }}
      >
        <span className="zkm-type-title-sm" style={{ color: "var(--text-primary)" }}>
          {copy.title}
        </span>
        <TopNavIconButton icon="x" ariaLabel={copy.close} onClick={onClose} />
      </div>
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
            <PrimaryGradientButton
              title={busy ? copy.cancelling : copy.cancel}
              buttonStyle="danger"
              isLoading={busy}
              onClick={() => void cancel()}
            />
            <PrimaryGradientButton
              title={copy.keep}
              buttonStyle="secondary"
              isDisabled={busy}
              onClick={onClose}
            />
          </>
        )}
      </div>
    </Modal>
  )
}
