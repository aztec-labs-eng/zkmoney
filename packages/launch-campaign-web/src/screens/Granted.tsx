import { useEffect } from "react"
import { Backdrop, GradientButton, UserHeader } from "../components/Chrome"
import { ConfettiBurst } from "../components/ConfettiBurst"
import { ping, pingOncePerVisit } from "../lib/metrics"
import { DEV_TOOLS_ENABLED, devKnobs } from "../mocks"
import { reservationIsFree, reservationTerms, walletHandoffUrl } from "../registration/handoff"
import { depositAmountLabel, signedTermsLabel } from "../registration/registrationFee"
import { useApp } from "../state/app"

/** "You're in!" — replaces the queue hub once the backend grants access. */
export function Granted() {
  const { user } = useApp()
  useEffect(() => {
    pingOncePerVisit("campaign_granted_seen")
  }, [])
  if (!user) return null

  // The batch route keeps the tag free while its window is open; after that it costs the fee.
  const tagFree =
    DEV_TOOLS_ENABLED && devKnobs.waiver !== "auto"
      ? devKnobs.waiver === "free"
      : reservationIsFree(user.handle)
  // Prefer what the operator signed for this name over the configured quote.
  const terms = reservationTerms(user.handle)
  const amount = terms ? signedTermsLabel(terms) : depositAmountLabel(tagFree)

  return (
    <div className="lcw-screen lcw-granted">
      <Backdrop dim />
      <ConfettiBurst />
      <UserHeader user={user} />
      <main className="lcw-queue__content">
        <div className="lcw-queue__position">
          <p className="lcw-queue__label">QUEUE POSITION</p>
          <p className="lcw-queue__number">You&rsquo;re in!</p>
          <p className="lcw-queue__delta">Access unlocked</p>
          {amount && (
            <p className="lcw-queue__wait">
              {tagFree ? `Tag free. ${amount} to activate.` : `${amount} to activate.`}
            </p>
          )}
        </div>
        {/* The deposit row's handoff plus the grant hint (access=granted): the wallet may offer
         * entry before a deposit, and still re-checks admission itself with a bootstrap-key
         * signature (/api/admission/verify). */}
        <GradientButton
          className="lcw-granted__launch"
          onClick={() => {
            ping("campaign_launch_app_clicked")
            window.open(walletHandoffUrl(user.handle, true), "_blank", "noopener")
          }}
        >
          Launch app
        </GradientButton>
      </main>
    </div>
  )
}
