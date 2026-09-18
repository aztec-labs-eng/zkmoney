import { useEffect, useState } from "react"
import { INVITE_LINK_SOURCE_TYPE } from "../../lib/invite/constants"
import { Backdrop, GlassPill, GradientButton, VerifiedHeader, XGlyph } from "../components/Chrome"
import { ConfettiBurst } from "../components/ConfettiBurst"
import { TagCard } from "../components/TagCard"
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
  const { user } = useApp()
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
      <ConfettiBurst />
      <VerifiedHeader user={user} onSignIn={() => setSigningIn(true)} />
      <main className="lcw-verified__content">
        <h1 className="lcw-verified__headline">
          Welcome back
          <br />
          zk.money friend!
        </h1>
        <p className="lcw-verified__subhead">@{user.handle}.zk.money is now your payment tag.</p>
        <TagCard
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
            Share on <XGlyph size={18} />
          </GlassPill>
          <GradientButton
            className="lcw-verified__open"
            onClick={() => openWalletHandoff(user.handle, true)}
          >
            Open wallet
          </GradientButton>
        </div>
      </main>
      {signingIn && <SignInFlow onClose={() => setSigningIn(false)} />}
    </div>
  )
}
