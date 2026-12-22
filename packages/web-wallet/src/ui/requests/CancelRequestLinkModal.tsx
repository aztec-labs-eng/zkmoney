import { useState } from "react"
import { useAnalytics } from "../../lib/analytics"
import { actionFailed } from "@obsidion/wallet-features/failureCode"
import { CancelRequestSheet } from "../parts/CancelRequestSheet/CancelRequestSheet"
import { cancelRequestById } from "@obsidion/wallet-features/flows/contacts/requestActions"
import { useSession } from "../../session/session"
import copy from "@obsidion/wallet-features/requests/CancelRequestLinkModal/CancelRequestLinkModal.copy"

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
      busy={busy}
      failure={failed ? copy.failed : undefined}
      gone={gone}
      onCancel={() => void cancel()}
      onClose={onClose}
    />
  )
}
