import { useState, type ReactNode } from "react"
import { BrandLockup } from "../../ui/BrandLockup"
import { EndpointsModal, customEndpointsLabel } from "../../ui/EndpointsModal"
import { useEndpointsHeld } from "../../ui/endpointsHold"
import { usePxeBoot } from "../../ui/PxeBoot"
import { getConfig } from "../../config/env"
import { getDesktopL1Bridge } from "../../platform/desktopBridge"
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
            {getDesktopL1Bridge() === null && <EndpointsPill />}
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
 * The way to the endpoint editor before sign-in, where Settings is out of reach. Saving reloads the
 * page, so it is disabled while the PXE boots or a screen holds it; and while another tab has the
 * wallet open, since a save would change that tab's endpoints rather than fix this one. The desktop
 * launcher's page owns endpoints there.
 */
function EndpointsPill() {
  const [open, setOpen] = useState(false)
  const held = useEndpointsHeld()
  const { bootStatus, bootError } = usePxeBoot()
  const blocked = bootStatus === "booting" || bootError?.kind === "pool-busy"
  const label = customEndpointsLabel(getConfig().endpoints)
  return (
    <>
      <button
        type="button"
        className="zkm-btn-reset ww-invite__pill"
        data-testid="invite-endpoints"
        disabled={held || blocked}
        onClick={() => setOpen(true)}
      >
        {(label ?? "Endpoints").toUpperCase()}
      </button>
      {open && <EndpointsModal onClose={() => setOpen(false)} />}
    </>
  )
}
