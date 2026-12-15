import { useState } from "react"
import { useAnalytics } from "../../lib/analytics"
import { actionFailed } from "@obsidion/wallet-features/failureCode"
import { CancelRequestSheet } from "../parts/CancelRequestSheet/CancelRequestSheet"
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
  const [failed, setFailed] = useState(false)

  const cancel = async () => {
    if (busy) return
    setBusy(true)
    setFailed(false)
    try {
      if (await cancelRequestById(session, requestId)) {
        onClose()
        return
      }
      setGone(true)
    } catch (cause) {
      actionFailed(analytics.fireEvent, "request-link:remove", cause)
      session.page.platform.errors.report(cause, "request-link:remove")
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <CancelRequestSheet
      warning={copy.warning}
      busy={busy}
      failure={failed ? copy.failed : undefined}
      gone={gone}
      onCancel={() => void cancel()}
      onClose={onClose}
    />
  )
}
