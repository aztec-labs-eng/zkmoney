import { useEffect } from "react"
import { INVITE_LINK_SOURCE_TYPE } from "../../lib/invite/constants"
import iconX from "../assets/icon-x.svg"
import { Backdrop, GlassPill, GradientButton, VerifiedHeader } from "../components/Chrome"
import { ShareCard } from "../components/ShareCard"
import { tagInviteUrl, useInviteUrl } from "../invites"
import { pingOncePerVisit } from "../lib/metrics"
import { openWalletHandoff, prepareWalletHandoff } from "../registration/walletHandoff"
import { openXCompose } from "../share"
import { useApp } from "../state/app"
import { pingWalletHandoff } from "../lib/walletHandoffMetrics"
import { openWalletEnter } from "../registration/handoff"
import { registrationKind } from "../registration/registrationFee"

/**
 * Full-page success after a past-user verification: the tag is claimed, the share card doubles as
 * the X post image, and Open wallet hands off to the wallet's onboarding with the tag preset.
 */
export function Verified() {
  const { user, tagEarned } = useApp()
  const { url: inviteUrl, ready } = useInviteUrl(INVITE_LINK_SOURCE_TYPE.GENERAL_INVITE, user)
  useEffect(() => {
    pingOncePerVisit("campaign_verified_seen")
    void prepareWalletHandoff()
  }, [])
  if (!user) return null

  return (
    <div className="lcw-screen lcw-verified">
      <Backdrop dim />
      <VerifiedHeader
        user={user}
        onSignIn={() => {
          pingWalletHandoff({ trigger: "click", account: "existing", screen: "verified" })
          openWalletEnter(user.handle)
        }}
      />
      <main className="lcw-verified__content">
        <h1 className="lcw-verified__headline">
          Welcome back
          <br />
          zk.money friend!
        </h1>
        <p className="lcw-verified__subhead">@{user.handle}.zk.money is now your payment tag.</p>
        <ShareCard
          handle={user.handle}
          label="I claimed my zk.money tag"
        />
        <div className="lcw-verified__ctas">
          <GlassPill
            className="lcw-verified__share"
            disabled={!ready}
            onClick={() => openXCompose(tagInviteUrl(inviteUrl, user.handle))}
          >
            Share on <img src={iconX} alt="X" width={24} height={24} />
          </GlassPill>
          <GradientButton
            className="lcw-verified__open"
            onClick={() => {
              pingWalletHandoff({
                trigger: "click",
                account: "new",
                screen: "verified",
                kind: registrationKind(tagEarned),
              })
              void openWalletHandoff(user.handle, tagEarned)
            }}
          >
            Open wallet
          </GradientButton>
        </div>
      </main>
    </div>
  )
}
