import type { ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { useStore } from "@obsidion/front-core/react"
import { Card, Icon, PrimaryGradientButton, ScreenNavBar, Spinner } from "@obsidion/web-ds"
import {
  linkSipaStatus,
  linkSipaUnread,
  shownLinkSipa,
} from "@obsidion/wallet-features/linkSipa/linkSipaStatus"
import type { LinkSipaRead } from "@obsidion/front-core"
import copy from "@obsidion/wallet-features/linkSipa/LinkSipaScreen/LinkSipaScreen.copy"
import { useSession } from "../../../session/session"
import { usdAtomic } from "../../parts/format"

/** The card every link SIPA page shows its link in. */
export function LinkSipaFrame({ children }: { children: ReactNode }) {
  const navigate = useNavigate()
  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
      <ScreenNavBar title={copy.title} onLeading={() => navigate("/")} />
      <Card style={{ marginTop: 24 }}>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 12,
            padding: "18px 8px",
            textAlign: "center",
          }}
        >
          {children}
        </div>
      </Card>
    </div>
  )
}

/**
 * A link as L1 has it: what it holds, or why it can no longer pay. `children` draws what a link
 * that can still pay offers, from its read.
 */
export function LinkSipaCard({
  fragment,
  children,
}: {
  fragment: string
  children: (read: LinkSipaRead) => ReactNode
}) {
  const entry = useSession().page.linkSipa(fragment)
  const read = useStore(entry, shownLinkSipa)
  const unread = useStore(entry, linkSipaUnread)
  if (!read) {
    return (
      <LinkSipaFrame>
        {unread ? (
          <>
            <p className="ww-invite-modal-error" role="alert">
              {copy.unread}
            </p>
            <PrimaryGradientButton
              title={copy.tryAgain}
              buttonStyle="dark"
              onClick={entry.refresh}
            />
          </>
        ) : (
          <Spinner size={20} />
        )}
      </LinkSipaFrame>
    )
  }
  const status = linkSipaStatus(read)
  const closed = status === "claimable" ? undefined : copy.closed[status]
  return (
    <LinkSipaFrame>
      <span className="ww-invite-modal-badge">
        <Icon name="link" size={32} color="#fff" />
      </span>
      <div className="ww-paylink-summary" data-testid="link-sipa" data-status={status}>
        <span className="ww-paylink-summary__label">{closed ? closed.title : copy.label}</span>
        {!closed && (
          <span className="ww-paylink-summary__amount" data-testid="link-sipa-amount">
            {usdAtomic(read.amount)}
          </span>
        )}
      </div>
      {closed ? <p className="ww-paylink-summary__caption">{closed.caption}</p> : children(read)}
    </LinkSipaFrame>
  )
}

/** The page of a fragment that is no link. */
export function LinkSipaMalformed() {
  return (
    <LinkSipaFrame>
      <p className="ww-paylink-summary__caption">{copy.malformed}</p>
    </LinkSipaFrame>
  )
}
