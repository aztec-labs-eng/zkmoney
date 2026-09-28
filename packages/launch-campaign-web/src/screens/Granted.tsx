import { useEffect } from "react"
import { Backdrop, GradientButton, UserHeader } from "../components/Chrome"
import { ConfettiBurst } from "../components/ConfettiBurst"
import { SwitchTagLink } from "../components/SwitchTagLink"
import { pingOncePerVisit } from "../lib/metrics"
import { pingWalletHandoff } from "../lib/walletHandoffMetrics"
import { DEV_TOOLS_ENABLED, devKnobs } from "../mocks"
import { depositAmount, registrationKind } from "../registration/registrationFee"
import { openWalletHandoff, prepareWalletHandoff } from "../registration/walletHandoff"
import { useApp } from "../state/app"

/** "You're in!" — replaces the queue hub once the backend grants access. */
export function Granted() {
  const { user, tagEarned } = useApp()
  useEffect(() => {
    pingOncePerVisit("campaign_granted_seen")
    void prepareWalletHandoff()
  }, [])
  if (!user) return null

  const tagFree =
    DEV_TOOLS_ENABLED && devKnobs.waiver !== "auto" ? devKnobs.waiver === "free" : tagEarned
  const amount = depositAmount(registrationKind(tagFree))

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
              {tagFree
                ? `Tag free. Deposit ${amount} to activate.`
                : `Deposit ${amount} to activate.`}
            </p>
          )}
        </div>
        {/* Same handoff as the deposit row: name + passkey hints, and the key material over the
         * bridge when this page derived it; the wallet re-checks admission itself with a
         * bootstrap-key signature (/api/admission/verify). */}
        <GradientButton
          className="lcw-granted__launch"
          onClick={() => {
            pingWalletHandoff({
              trigger: "click",
              account: "new",
              screen: "granted",
              kind: registrationKind(tagFree),
            })
            void openWalletHandoff(user.handle, tagFree)
          }}
        >
          Launch app
        </GradientButton>
        <SwitchTagLink />
      </main>
    </div>
  )
}
