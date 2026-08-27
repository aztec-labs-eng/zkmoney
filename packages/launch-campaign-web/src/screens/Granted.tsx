import { Backdrop, GradientButton, UserHeader } from "../components/Chrome"
import { ConfettiBurst } from "../components/ConfettiBurst"
import { walletHandoffUrl } from "../registration/handoff"
import { useApp } from "../state/app"

/** "You're in!" — replaces the queue hub once the backend grants access. */
export function Granted() {
  const { user } = useApp()
  if (!user) return null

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
