import { useState } from "react"
import { Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { Confetti } from "../components/Confetti"
import { Modal } from "../components/Modal"
import { ShareCard } from "../components/ShareCard"
import { referralLink } from "../config"
import { ctaBeforeXLogo, QUEUE, SHARE_TAG } from "../copy"
import { openCompose, xComposeUrl } from "../lib/share"

export interface ShareTagModalProps {
  handle: string
  /** Marks the "Share your @tag" row complete. */
  onShared: () => void
  onClose: () => void
}

/**
 * Entry point B for sharing the tag: the Queue Actions row, for users who skipped the prompt on
 * Screen 2. Unlike that prompt, this opens a modal first and ends on a success screen.
 */
export function ShareTagModal({ handle, onShared, onClose }: ShareTagModalProps) {
  const [shared, setShared] = useState(false)

  const share = () => {
    openCompose(xComposeUrl(SHARE_TAG.postDraft, referralLink(handle)))
    onShared()
    setShared(true)
  }

  if (shared) {
    return (
      <Modal title={SHARE_TAG.successTitle} onClose={onClose} width={340}>
        <Confetti />
        <div className="lc-share lc-share--success">
          <p className="lc-share__eyebrow">
            <span className="lc-queue__delta-caret" aria-hidden="true" />
            {SHARE_TAG.successEyebrow}
          </p>
          <span className="lc-share__seal" aria-hidden="true">
            <Icon name="check" size={30} color="#fff" strokeWidth={3} />
          </span>
          <h2 className="lc-share__title">{SHARE_TAG.successTitle}</h2>
          <p className="lc-share__body">{SHARE_TAG.successBody}</p>
          <button type="button" className="lc-link" onClick={onClose}>
            {SHARE_TAG.successCta} <Icon name="arrow-right" size={10} />
          </button>
        </div>
      </Modal>
    )
  }

  return (
    <Modal title={SHARE_TAG.title} onClose={onClose} width={340}>
      <div className="lc-share">
        <p className="lc-share__badge">{QUEUE.rewardQueueJump}</p>
        <h2 className="lc-share__title">{SHARE_TAG.title}</h2>
        <p className="lc-share__body">{SHARE_TAG.subtext}</p>

        <ShareCard handle={handle} />

        <PrimaryGradientButton
          title={ctaBeforeXLogo(SHARE_TAG.cta)}
          trailingIcon="x-logo"
          onClick={share}
        />

        <p className="lc-share__helper">
          <Icon name="info-circle" size={12} />
          {SHARE_TAG.helper}
        </p>
      </div>
    </Modal>
  )
}
