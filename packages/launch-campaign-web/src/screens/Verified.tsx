import { useCallback, useEffect, useState } from "react"
import { Backdrop, GradientButton, UserHeader, XGlyph } from "../components/Chrome"
import { ConfettiBurst } from "../components/ConfettiBurst"
import { Spinner } from "../components/Modal"
import { ShareCard } from "../components/ShareCard"
import { INVITE_LINK_SOURCE_TYPE } from "../../lib/invite/constants"
import { useInviteUrl, useOgCardUrl } from "../invites"
import { IS_PRODUCTION } from "../mocks"
import { postRewardAction } from "../rewards"
import { openXCompose } from "../share"
import { useApp } from "../state/app"
import { useQueuePosition } from "../state/useQueuePosition"

/** Cap on holding the reveal for the share card: card generation runs ~10s server-side after
 * sign-up, but its polling only gives up after ~60s, far too long to sit on a spinner. Past the
 * cap the page reveals with the card's own spinner frame and the image pops in when ready. */
const CARD_HOLD_MAX_MS = 15_000

/**
 * Screen 2: one-time post-verification prompt. This screen IS the share-tag modal step for entry
 * point A (ULT-565): compose fires on click and the site hands off to Queue Actions with the
 * notifications modal open. No success screen in this path. The page renders hidden (so the
 * share card's OG image loads) behind a spinner, and reveals together with the confetti only
 * once the card settled or the hold cap expired.
 */
export function Verified() {
  const { user, arriveAtQueue } = useApp()
  const position = useQueuePosition()
  const { url: shareUrl, ready } = useInviteUrl(INVITE_LINK_SOURCE_TYPE.SHARE_TAG_ON_X, user)
  const ogCard = useOgCardUrl()
  const [cardReady, setCardReady] = useState(false)
  const [holdExpired, setHoldExpired] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setHoldExpired(true), CARD_HOLD_MAX_MS)
    return () => clearTimeout(timer)
  }, [])
  const markCardReady = useCallback(() => setCardReady(true), [])
  const show = cardReady || holdExpired
  if (!user) return null

  const onShare = () => {
    // Only production posts the invite link to X, so only production must wait for a real,
    // attributable URL. Outside it the share just credits and advances — a URL it never posts must
    // not gate the button (that left it permanently disabled whenever /api/invites/mine was unset).
    if (IS_PRODUCTION && !ready) return
    if (IS_PRODUCTION) openXCompose(shareUrl)
    postRewardAction("share-tag-on-x")
    arriveAtQueue(true)
  }

  return (
    <div className="lcw-screen lcw-verified">
      <Backdrop dim />
      {show && <ConfettiBurst />}
      <div className={"lcw-verified__page" + (show ? "" : " lcw-verified__page--holding")}>
        <UserHeader user={user} />
        <main className="lcw-verified__content">
          <div className="lcw-verified__text">
            {/* Real position only; a non-breaking space holds the line while it loads. */}
            <p className="lcw-verified__position">
              {position === null ? " " : `Position #${position.toLocaleString("en-US")}`}
            </p>
            <h1 className="lcw-verified__headline">You&rsquo;re on the list!</h1>
            <p className="lcw-verified__subhead">
              {user.tag.toLowerCase()} is now your private payments tag.
            </p>
          </div>
          <div className="lcw-verified__card">
            <ShareCard
              user={user}
              ogImageUrl={ogCard.url}
              ogImagePending={ogCard.pending}
              onCardSettled={markCardReady}
            />
            <p className="lcw-verified__jump">Jump the queue by sharing your @tag on X</p>
          </div>
          <div className="lcw-verified__actions">
            <GradientButton
              className="lcw-verified__share"
              onClick={onShare}
              disabled={IS_PRODUCTION && !ready}
            >
              Share on <XGlyph />
            </GradientButton>
            <button className="lcw-verified__skip" onClick={() => arriveAtQueue(false)}>
              Skip
            </button>
          </div>
        </main>
      </div>
      {!show && (
        <div className="lcw-signing-in">
          <Spinner size={40} />
        </div>
      )}
    </div>
  )
}
