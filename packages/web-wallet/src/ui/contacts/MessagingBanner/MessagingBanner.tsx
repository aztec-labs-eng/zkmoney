import { NO_SERVICE } from "@zkmoney/front-core"
import { useStore } from "@zkmoney/front-core/react"
import copy from "@zkmoney/wallet-features/contacts/MessagingBanner.copy"
import { messagingState } from "@zkmoney/wallet-features/contacts/messaging"
import words from "@zkmoney/wallet-features/errorCatalog.copy"
import { useSession } from "../../../session/session"
import styles from "./MessagingBanner.module.css"

/** The words for each state the banner shows: the ones a send fails with, and the inbox's stop. */
const SHOWN = {
  unsupported: words["messaging.unsupported"],
  failed: words["messaging.failed"],
  stopped: copy.inboxStopped,
} as const

/**
 * Messaging-state banner for the contacts surfaces. Renders nothing unless messaging is unsupported
 * or failed, or the inbox has stopped.
 */
export function MessagingBanner() {
  const { xmtpClient, xmtpCatchUp } = useSession()
  const client = useStore(xmtpClient ?? NO_SERVICE, messagingState)
  const inbox = useStore(xmtpCatchUp)
  const shown =
    client === "unsupported" || client === "failed" ? client : inbox === "stopped" ? inbox : null
  if (!shown) return null
  return (
    <div role="status" className={styles.banner}>
      {SHOWN[shown]}
    </div>
  )
}
