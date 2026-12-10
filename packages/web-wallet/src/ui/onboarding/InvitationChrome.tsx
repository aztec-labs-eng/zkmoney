import { useState, type ReactNode } from "react"
import { useStore } from "@obsidion/front-core/react"
import { AppStoreLinks } from "../parts/AppStoreLinks/AppStoreLinks"
import { BrandLockup } from "../parts/BrandLockup"
import { EndpointsModal, customEndpointsLabel } from "../parts/EndpointsModal"
import { useEndpointsHeld } from "../../session/endpointsHold"
import { enteredIdentity } from "../../session/account"
import { useOpenSession } from "../../session/session"
import type { Session } from "@obsidion/front-core"
import { usePxeBoot, type BootPage } from "../shell/PxeBoot/PxeBoot"
import { usePhoneLayout } from "../parts/usePhoneLayout"
import inviteGradient from "../../assets/onboarding/invite-gradient.svg"
import landingGradient from "../../assets/onboarding/landing-gradient.svg"

type ChromePage = BootPage & Pick<Session["page"], "endpointHolds">

/**
 * Full-bleed invitation frame (ULT-667): the designed gradient canvas, top bar with
 * the wordmark and, off phones, the early-access pill, centered content, and the app's store
 * badges under it while no account is signed in. The modal steps of the signup flow render over it.
 */
export function InvitationChrome({
  actions,
  bare = false,
  landing = false,
  pill = true,
  storeBadges = true,
  page,
  children,
}: {
  /** Controls at the bar's end, after the pill. */
  actions?: ReactNode
  /** Drops the wordmark and the early-access pill, for content that carries its own. */
  bare?: boolean
  /** The fresh-start landing's darker canvas. */
  landing?: boolean
  /** The early-access pill; off for pages that are not an invitation (the 404). */
  pill?: boolean
  /** The app's store badges under the content; off for content that carries its own (the landing). */
  storeBadges?: boolean
  page: ChromePage
  children: ReactNode
}) {
  const phone = usePhoneLayout()
  const session = useOpenSession()
  return (
    <div className="ww-invite">
      {landing ? (
        <img className="ww-invite__gradient--landing" src={landingGradient} alt="" aria-hidden />
      ) : (
        <img className="ww-invite__gradient" src={inviteGradient} alt="" aria-hidden />
      )}
      <header className="ww-invite__topbar">
        {!bare && <BrandLockup />}
        <span className="ww-invite__topbar-end">
          <EndpointsPill page={page} />
          {!bare && pill && !phone && (
            <span className="ww-invite__pill" data-testid="early-access-pill">
              EARLY ACCESS
              <span className="ww-invite__pill-open">OPEN</span>
            </span>
          )}
          {actions}
        </span>
      </header>
      <div className="ww-invite__center">{children}</div>
      {storeBadges && session && <SignedOutAppLinks session={session} />}
    </div>
  )
}

/** The store badges, once the page knows no account is signed in on this browser. */
function SignedOutAppLinks({ session }: { session: Session }) {
  const identity = useStore(session.identity)
  const { passkeyMap } = useStore(session.device)
  if (enteredIdentity(identity, passkeyMap, session.page.config.rpId) !== null) return null
  return (
    <footer className="ww-invite__apps">
      <AppStoreLinks />
    </footer>
  )
}

/**
 * The way to the endpoint editor before sign-in, where Settings is out of reach. Saving reloads the
 * page, so it is disabled while the PXE boots or a screen holds it.
 */
function EndpointsPill({ page }: { page: ChromePage }) {
  const { config } = page
  const [open, setOpen] = useState(false)
  const held = useEndpointsHeld(page.endpointHolds)
  const session = useOpenSession()
  const { bootStatus } = usePxeBoot(page)
  const label = customEndpointsLabel(config.endpoints)
  return (
    <>
      <button
        type="button"
        className="zkm-btn-reset ww-invite__pill"
        data-testid="invite-endpoints"
        disabled={held || bootStatus === "booting"}
        onClick={() => setOpen(true)}
      >
        {(label ?? "Endpoints").toUpperCase()}
      </button>
      {open && <EndpointsModal session={session} config={config} onClose={() => setOpen(false)} />}
    </>
  )
}
