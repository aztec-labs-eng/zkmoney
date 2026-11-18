import { useMemo } from "react"
import { Navigate, useLocation, useNavigate } from "react-router-dom"
import { decodeRequestInline, normalizeTag, type RequestInlinePacket } from "@obsidion/front-core"
import { GradientText, TopNavIconButton } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { useBack } from "../../../ui/hooks"
import { paidAnotherWay } from "../../contacts/requestActions"
import { useNameClaimPending } from "../../registration/openRegistration"
import { PaidAnotherWay } from "../PaidAnotherWay/PaidAnotherWay"
import { PaySummary } from "../RequestLandingScreen"
import copy from "./PaidAnotherWayScreen.copy"
import styles from "./PaidAnotherWayScreen.module.css"

/** The request a link's fragment carries, or null for one that can't be read. */
function readRequest(hash: string): RequestInlinePacket | null {
  try {
    const decoded = decodeRequestInline(hash.replace(/^#/, ""))
    const requesterTag = normalizeTag(decoded.requesterTag)
    return requesterTag ? { ...decoded, requesterTag } : null
  } catch {
    return null
  }
}

/**
 * `/requests/paid-another-way#<link>`: a signed-in payer tells a request link's requester they
 * paid another way. It waits while the account's tag claim lands: the requester checks the claim
 * against the payer's tag.
 */
export function PaidAnotherWayScreen() {
  const session = useSession()
  const navigate = useNavigate()
  const { hash } = useLocation()
  const back = useBack("/")
  const claimPending = useNameClaimPending()
  const packet = useMemo(() => readRequest(hash), [hash])
  if (!packet) return <Navigate to="/" replace />
  const tag = packet.requesterTag
  return (
    <div className="ww-panel ww-receive">
      <div className="ww-panel__head ww-modal__head">
        <span className="ww-modal__head-slot">
          <TopNavIconButton icon="arrow-left" ariaLabel={copy.back} onClick={back} />
        </span>
        <span className="ww-modal__head-title">
          <GradientText size={24} weight={700}>
            {copy.title}
          </GradientText>
        </span>
        <span className="ww-modal__head-slot" />
      </div>
      <div className={`ww-panel__scroll ww-receive__body ${styles.body}`}>
        <PaySummary packet={packet} />
        {claimPending ? (
          <p className={styles.waiting}>{fmt(copy.waiting, { tag })}</p>
        ) : (
          <PaidAnotherWay
            tag={tag}
            onTell={() =>
              paidAnotherWay(session, {
                id: packet.requestId,
                requesterTag: tag,
                networkId: packet.networkId,
              })
            }
            onDone={() => navigate("/", { replace: true })}
          />
        )}
      </div>
    </div>
  )
}
