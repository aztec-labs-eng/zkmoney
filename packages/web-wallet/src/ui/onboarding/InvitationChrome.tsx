import { useState, type ReactNode } from "react"
import { BrandLockup } from "../parts/BrandLockup"
import { EndpointsModal, customEndpointsLabel } from "../parts/EndpointsModal"
import { useEndpointsHeld } from "../../session/endpointsHold"
import { useOpenSession } from "../../session/session"
import type { Session } from "@obsidion/front-core"
import { usePxeBoot, type BootPage } from "../shell/PxeBoot/PxeBoot"
import { usePhoneLayout } from "../parts/usePhoneLayout"
import inviteGradient from "../../assets/onboarding/invite-gradient.svg"
import landingGradient from "../../assets/onboarding/landing-gradient.svg"

type ChromePage = BootPage & Pick<Session["page"], "endpointHolds">

export function InvitationChrome({
  actions,
  bare = false,
  landing = false,
  pill = true,
  top = false,
  page,
  children,
}: {
  actions?: ReactNode
  bare?: boolean
  landing?: boolean
  pill?: boolean
  top?: boolean
  page: ChromePage
  children: ReactNode
}) {
  const phone = usePhoneLayout()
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
      <div className={`ww-invite__center${top ? " ww-invite__center--top" : ""}`}>{children}</div>
    </div>
  )
}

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
