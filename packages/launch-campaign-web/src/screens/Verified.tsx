import { useEffect, useState } from "react"
import { INVITE_LINK_SOURCE_TYPE } from "../../lib/invite/constants"
import iconX from "../assets/icon-x.svg"
import { Backdrop, ConfettiBackdrop, GlassPill, GradientButton, VerifiedHeader } from "../components/Chrome"
import { ShareCard } from "../components/ShareCard"
import { SignInFlow } from "../flows/SignInFlow"
import { tagInviteUrl, useInviteUrl } from "../invites"
import { pingOncePerVisit } from "../lib/metrics"
import { mountWalletBridge, openWalletHandoff } from "../registration/walletBridge"
import { openXCompose } from "../share"
import { useApp } from "../state/app"

/**
 * Full-page success after a past-user verification: the tag is claimed, the share card doubles as
 * the X post image, and Open wallet hands off to the wallet's onboarding with the tag preset.
 */
export function Verified() {
  const { user, tagEarned } = useApp()
  const [signingIn, setSigningIn] = useState(false)
  const { url: inviteUrl, ready } = useInviteUrl(INVITE_LINK_SOURCE_TYPE.GENERAL_INVITE, user)
  useEffect(() => {
    pingOncePerVisit("campaign_verified_seen")
    mountWalletBridge()
  }, [])
  if (!user) return null

  return (
    <div className="lcw-screen lcw-verified">
      <Backdrop dim />
      <ConfettiBackdrop />
      <VerifiedHeader user={user} onSignIn={() => setSigningIn(true)} />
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
          chip="Reserve your zk.money tag"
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
            onClick={() => openWalletHandoff(user.handle, tagEarned)}
          >
            Open wallet
          </GradientButton>
        </div>
      </main>
      {signingIn && <SignInFlow onClose={() => setSigningIn(false)} />}
    </div>
  )
}
