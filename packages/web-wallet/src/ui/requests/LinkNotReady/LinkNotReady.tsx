/**
 * A split's or request's link opened before its publish landed. The page keeps looking and opens it
 * once it does; after a minute it says the sender may need to check it, while it still looks.
 */
import { useState } from "react"
import { useStore } from "@obsidion/front-core/react"
import { StatusMessage } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/requests/LinkNotReady/LinkNotReady.copy"
import type { useSession } from "../../../session/session"
import { InvitationChrome } from "../../onboarding/InvitationChrome"
import styles from "./LinkNotReady.module.css"

/** How long the page waits before it says the link may not be coming. */
const LATE_MS = 60_000

export function LinkNotReady({
  kind,
  page,
}: {
  kind: "split" | "request"
  page: ReturnType<typeof useSession>["page"]
}) {
  const [shownAt] = useState(() => page.now())
  const late = useStore(page.seconds, (now) => now - shownAt >= LATE_MS)
  return (
    <InvitationChrome page={page}>
      <div className={styles.page} data-testid="link-not-ready" data-late={late}>
        {late ? (
          <StatusMessage
            lead="clock"
            title={copy.notReady[kind]}
            body={copy.askSender}
            checking={copy.stillChecking}
          />
        ) : (
          <StatusMessage lead="spinner" title={copy.almostReady} body={copy.justCreated[kind]} />
        )}
      </div>
    </InvitationChrome>
  )
}
