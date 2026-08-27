import { useState } from "react"
import badgeSuccess from "../assets/badge-success.png"
import confettiPng from "../assets/confetti.png"
import { GradientButton, GlassPill, XGlyph } from "../components/Chrome"
import { ConfettiBurst } from "../components/ConfettiBurst"
import { Modal } from "../components/Modal"
import { ShareCard } from "../components/ShareCard"
import { INVITE_LINK_SOURCE_TYPE } from "../../lib/invite/constants"
import { useInviteUrl, useOgCardUrl } from "../invites"
import { IS_PRODUCTION } from "../mocks"
import { openXCompose } from "../share"
import { useApp } from "../state/app"
import { usePostRewardAction } from "../state/useAdmission"

/**
 * ULT-565 entry point B: the Queue Actions row for users who skipped sharing on Screen 2. The
 * modal opens first, compose fires from inside it, and the flow ends on the success screen.
 */
export function ShareTagFlow() {
  const { user, closeFlow, markTagShared } = useApp()
  const [step, setStep] = useState<"entry" | "success">("entry")
  const { url: shareUrl, ready } = useInviteUrl(INVITE_LINK_SOURCE_TYPE.SHARE_TAG_ON_X, user)
  const ogCard = useOgCardUrl()
  const rewardAction = usePostRewardAction()
  if (!user) return null

  const onShare = () => {
    // Only production posts the invite link to X, so only production must wait for a real,
    // attributable URL. Outside it the share just credits and advances — a URL it never posts must
    // not gate the button (that left it permanently disabled whenever /api/invites/mine was unset).
    if (IS_PRODUCTION && !ready) return
    if (IS_PRODUCTION) openXCompose(shareUrl)
    rewardAction.mutate("share-tag-on-x")
    markTagShared()
    setStep("success")
  }

  if (step === "success") {
    return (
      <Modal className="lcw-sheet--result" onClose={closeFlow}>
        <img className="lcw-sheet__confetti" src={confettiPng} alt="" />
        <ConfettiBurst pieces={80} />
        <div className="lcw-result">
          <p className="lcw-result__caption">▲ Moved up the queue!</p>
          <img className="lcw-result__badge" src={badgeSuccess} alt="" />
          <h2>You&rsquo;re getting closer to access!</h2>
          <p>Every friend who joins using your link moves you up the queue.</p>
          <GlassPill onClick={closeFlow}>
            Back to dashboard
            <span aria-hidden> →</span>
          </GlassPill>
        </div>
      </Modal>
    )
  }

  return (
    <Modal onClose={closeFlow}>
      <div className="lcw-share">
        <p className="lcw-share__badge">Queue jump</p>
        <h2 className="lcw-share__title">Share your @tag on X</h2>
        <p className="lcw-share__subtext">
          Show your support for private payments by sharing your @tag.
        </p>
        <ShareCard user={user} ogImageUrl={ogCard.url} ogImagePending={ogCard.pending} />
        <GradientButton
          className="lcw-share__cta"
          onClick={onShare}
          disabled={IS_PRODUCTION && !ready}
        >
          Share on <XGlyph />
        </GradientButton>
        <p className="lcw-helper">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="#bfc2d7" aria-hidden>
            <path d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20Zm1 9h-2v6h2v-6Zm0-4h-2v2h2V7Z" />
          </svg>
          Your X handle is your payment tag &lsquo;handle.zk.money&rsquo; instead of a complex 0x
          address. Your balance and history stay private.
        </p>
      </div>
    </Modal>
  )
}
