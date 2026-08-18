import { Backdrop, GradientButton, UserHeader, XGlyph } from "../components/Chrome"
import { ConfettiBurst } from "../components/ConfettiBurst"
import { ShareCard } from "../components/ShareCard"
import { INVITE_LINK_SOURCE_TYPE } from "../../lib/invite/constants"
import { displayInviteUrl, useInviteUrl, useOgCardUrl } from "../invites"
import { postRewardAction } from "../rewards"
import { openXCompose } from "../share"
import { useApp } from "../state/app"
import { useQueueStats } from "../state/useQueueStats"

/**
 * Screen 2: one-time post-verification prompt. This screen IS the share-tag modal step for entry
 * point A (ULT-565): compose fires on click and the site hands off to Queue Actions with the
 * notifications modal open. No success screen in this path.
 */
export function Verified() {
  const { user, arriveAtQueue } = useApp()
  const stats = useQueueStats()
  const { url: shareUrl, ready } = useInviteUrl(INVITE_LINK_SOURCE_TYPE.SHARE_TAG_ON_X, user)
  const ogCard = useOgCardUrl()
  if (!user) return null

  const onShare = () => {
    if (!ready) return
    openXCompose(shareUrl)
    postRewardAction("share-tag-on-x")
    arriveAtQueue(true)
  }

  return (
    <div className="lcw-screen lcw-verified">
      <Backdrop dim />
      <ConfettiBurst />
      <UserHeader user={user} />
      <main className="lcw-verified__content">
        <div className="lcw-verified__text">
          <p className="lcw-verified__position">
            Position #{stats.position.toLocaleString("en-US")}
          </p>
          <h1 className="lcw-verified__headline">You&rsquo;re on the list!</h1>
          <p className="lcw-verified__subhead">
            {user.tag.toLowerCase()} is now your private payments tag.
          </p>
        </div>
        <div className="lcw-verified__card">
          <ShareCard
            user={user}
            link={ready ? displayInviteUrl(shareUrl) : "preparing your link…"}
            ogImageUrl={ogCard.url}
            ogImagePending={ogCard.pending}
          />
          <p className="lcw-verified__jump">Jump the queue by sharing your @tag on X</p>
        </div>
        <div className="lcw-verified__actions">
          <GradientButton className="lcw-verified__share" onClick={onShare} disabled={!ready}>
            Share on <XGlyph />
          </GradientButton>
          <button className="lcw-verified__skip" onClick={() => arriveAtQueue(false)}>
            Skip
          </button>
        </div>
      </main>
    </div>
  )
}
