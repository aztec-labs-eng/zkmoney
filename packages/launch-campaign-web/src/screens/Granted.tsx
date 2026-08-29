import { Backdrop, GradientButton, UserHeader } from "../components/Chrome"
import { ConfettiBurst } from "../components/ConfettiBurst"
import { DEV_TOOLS_ENABLED, devKnobs } from "../mocks"
import { walletHandoffUrl } from "../registration/handoff"
import { depositAmountLabel } from "../registration/registrationFee"
import { useApp } from "../state/app"

/** "You're in!" — replaces the queue hub once the backend grants access. */
export function Granted() {
  const { user } = useApp()
  if (!user) return null

  // The batch route keeps the tag free while its window is open; after that it costs the fee.
  const tagFree =
    DEV_TOOLS_ENABLED && devKnobs.waiver !== "auto"
      ? devKnobs.waiver === "free"
      : false
  const amount = depositAmountLabel(tagFree)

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
        {/* Same handoff as the deposit row: name + passkey hints; the wallet re-checks admission
         * itself with a bootstrap-key signature (/api/admission/verify). */}
        <GradientButton
          className="lcw-granted__launch"
          onClick={() => window.open(walletHandoffUrl(user.handle), "_blank", "noopener")}
        >
          Launch app
        </GradientButton>
      </main>
    </div>
  )
}
