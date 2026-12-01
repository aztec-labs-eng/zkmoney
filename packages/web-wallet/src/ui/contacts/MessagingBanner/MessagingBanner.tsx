import { NO_SERVICE } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { messagingState } from "@obsidion/wallet-features/contacts/messaging"
import words from "@obsidion/wallet-features/errorCatalog.copy"
import { useSession } from "../../../session/session"
import styles from "./MessagingBanner.module.css"

/** The words for each messaging state the banner shows: the ones a send fails with. */
const SHOWN = {
  unsupported: words["messaging.unsupported"],
  failed: words["messaging.failed"],
} as const

/** Messaging-state banner for the contacts surfaces. Renders nothing unless unsupported or failed. */
export function MessagingBanner() {
  const { xmtpClient } = useSession()
  const state = useStore(xmtpClient ?? NO_SERVICE, messagingState)
  if (state !== "unsupported" && state !== "failed") return null
  return (
    <div role="status" className={styles.banner}>
      {SHOWN[state]}
    </div>
  )
}
