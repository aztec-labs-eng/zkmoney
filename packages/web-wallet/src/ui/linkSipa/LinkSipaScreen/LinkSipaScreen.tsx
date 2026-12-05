import { Navigate, useLocation, useNavigate } from "react-router-dom"
import { stashLinkSipa } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { decodeLinkSipaLink } from "@obsidion/sdk"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { linkBuysTag } from "@obsidion/wallet-features/linkSipa/linkSipaStatus"
import copy from "@obsidion/wallet-features/linkSipa/LinkSipaScreen/LinkSipaScreen.copy"
import { enteredIdentity } from "../../../session/account"
import { useSession } from "../../../session/session"
import { OnboardingLayout } from "../../parts/OnboardingLayout"
import { LinkSipaCard, LinkSipaMalformed } from "../LinkSipaCard/LinkSipaCard"

/**
 * `/gift#fragment`: a link SIPA, for whoever opens it. It shows what the link holds on L1. A
 * visitor with no account starts a signup the link pays for: the link is stashed for the tab, and
 * the signup spends its ticket and has it pay the registration address. An account goes on to
 * `/gift/receive`, inside the wallet.
 */
export function LinkSipaScreen() {
  const navigate = useNavigate()
  const session = useSession()
  const fragment = useLocation().hash.replace(/^#/, "")
  const identity = useStore(session.identity)
  const { passkeyMap } = useStore(session.device)
  if (enteredIdentity(identity, passkeyMap, session.page.config.rpId) !== null)
    return <Navigate to={`/gift/receive#${fragment}`} replace />
  if (!decodeLinkSipaLink(fragment))
    return (
      <OnboardingLayout>
        <LinkSipaMalformed />
      </OnboardingLayout>
    )
  const startSignup = () => {
    stashLinkSipa(session.page.platform.storage.tabStash, fragment)
    navigate("/claim")
  }
  // Sign-in comes back here, and from here to the account's own page for the link.
  const logIn = () => navigate("/enter?choose=1", { state: { next: `/gift#${fragment}` } })
  return (
    <OnboardingLayout>
      <LinkSipaCard key={fragment} fragment={fragment}>
        {(read) => (
          <>
            <p className="ww-paylink-summary__caption">
              {linkBuysTag(read) ? copy.visitor.caption : copy.visitor.noTicket}
            </p>
            {linkBuysTag(read) && (
              <PrimaryGradientButton
                title={copy.visitor.create}
                testId="link-sipa-create"
                onClick={startSignup}
              />
            )}
            <p className="ww-invite-modal-foot">
              {copy.haveAccount}{" "}
              <button type="button" className="zkm-btn-reset ww-invite__link" onClick={logIn}>
                {copy.logIn}
              </button>
            </p>
          </>
        )}
      </LinkSipaCard>
    </OnboardingLayout>
  )
}
