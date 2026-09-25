import { useState, type ReactNode } from "react"
import { BrandLockup } from "../../ui/BrandLockup"
import { EndpointsModal, customEndpointsLabel } from "../../ui/EndpointsModal"
import { getConfig } from "../../config/env"
import inviteGradient from "../../assets/onboarding/invite-gradient.svg"

/**
 * Full-bleed invitation frame (ULT-667): the designed gradient canvas, top bar with
 * the wordmark and the early-access pill, centered content. The modal steps of
 * the signup flow render over it.
 */
export function InvitationChrome({
  topBar = true,
  actions,
  children,
}: {
  /** The onboarding carousel hides the bar (its frames carry only the gradient). */
  topBar?: boolean
  /** Controls at the bar's end, after the pill. */
  actions?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="ww-invite">
      <img className="ww-invite__gradient" src={inviteGradient} alt="" aria-hidden />
      {topBar && (
        <header className="ww-invite__topbar">
          <BrandLockup />
          <span className="ww-invite__topbar-end">
            <SavedEndpointsPill />
            <span className="ww-invite__pill" data-testid="early-access-pill">
              EARLY ACCESS
              <span className="ww-invite__pill-open">OPEN</span>
            </span>
            {actions}
          </span>
        </header>
      )}
      <div className="ww-invite__center">{children}</div>
    </div>
  )
}

/**
 * Settings sits behind sign-in, and sign-in reads L1 through the saved RPC, so a saved endpoint
 * that stops working would otherwise leave no way back before signing in. Desktop launcher values
 * are the launcher page's to change.
 */
function SavedEndpointsPill() {
  const [open, setOpen] = useState(false)
  const endpoints = getConfig().endpoints
  if (!Object.values(endpoints).some((e) => e.source === "settings")) return null
  const label = customEndpointsLabel(endpoints)
  return (
    <>
      <button
        type="button"
        className="zkm-btn-reset ww-invite__pill"
        data-testid="invite-endpoints"
        onClick={() => setOpen(true)}
      >
        {(label ?? "Endpoints").toUpperCase()}
      </button>
      {open && <EndpointsModal onClose={() => setOpen(false)} />}
    </>
  )
}
