import { useEffect, useRef, useState } from "react"
import { GlassPill, GradientButton, XGlyph } from "../components/Chrome"
import { Modal } from "../components/Modal"
import { ShareCard } from "../components/ShareCard"
import { FRIENDS_FOR_FREE_TAG } from "../../lib/rewards/constants"
import { INVITE_LINK_SOURCE_TYPE } from "../../lib/invite/constants"
import { displayInviteUrl, tagInviteUrl, useInviteUrl } from "../invites"
import { freeTagWindowEndsAt } from "../registration/handoff"
import { openXCompose } from "../share"
import { useApp } from "../state/app"
import { deadlineFormat } from "../screens/Waitlist"

type CopyState = "idle" | "copied" | "failed"

/** Invite friends: the share card, the tag's referral link, and the two ways to send it. */
export function InviteFlow() {
  const { user, closeFlow } = useApp()
  const [copyState, setCopyState] = useState<CopyState>("idle")
  const { url: linkUrl, ready } = useInviteUrl(INVITE_LINK_SOURCE_TYPE.GENERAL_INVITE, user)
  const revertTimer = useRef<number>(undefined)
  useEffect(() => () => clearTimeout(revertTimer.current), [])
  if (!user) return null

  const inviteUrl = ready ? tagInviteUrl(linkUrl, user.handle) : ""
  const friends = user.inviteCountGeneral + user.inviteCountShareOnX
  const deadline = freeTagWindowEndsAt(user.handle)

  const copy = async () => {
    if (!ready) return
    clearTimeout(revertTimer.current)
    try {
      await navigator.clipboard.writeText(inviteUrl)
      setCopyState("copied")
    } catch {
      setCopyState("failed")
    }
    revertTimer.current = window.setTimeout(() => setCopyState("idle"), 2000)
  }

  return (
    <Modal onClose={closeFlow} className="lcw-sheet--invite">
      <div className="lcw-invite">
        <div className="lcw-invite__head">
          <h2 className="lcw-invite__title">Invite friends</h2>
          <p className="lcw-invite__progress">
            {friends} of {FRIENDS_FOR_FREE_TAG} friends
            {deadline ? ` · by ${deadlineFormat.format(deadline)}` : ""}
          </p>
        </div>
        <ShareCard
          handle={user.handle}
          label="I reserved my zk.money tag"
          chip="Reserve your zk.money tag"
        />
        <div className="lcw-invite__share">
          <div className="lcw-referral">
            <span className="lcw-referral__label">Referral link</span>
            <span className="lcw-referral__value">
              {ready ? displayInviteUrl(inviteUrl) : "preparing your link…"}
            </span>
            <button
              className="lcw-referral__copy"
              onClick={() => void copy()}
              disabled={!ready}
              aria-label="Copy referral link"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="#fdfdfd" aria-hidden>
                <path d="M11 2H4a2 2 0 0 0-2 2v7h2V4h7V2Zm2 3H7a2 2 0 0 0-2 2v7c0 1.1.9 2 2 2h6a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2Z" />
              </svg>
            </button>
          </div>
          <div className="lcw-invite__actions">
            <GlassPill className="lcw-invite__copy" onClick={() => void copy()} disabled={!ready}>
              {copyState === "copied" ? "✓ Copied!" : "Copy link"}
            </GlassPill>
            <GradientButton
              className="lcw-invite__x"
              onClick={() => openXCompose(inviteUrl)}
              disabled={!ready}
            >
              Share on <XGlyph size={18} />
            </GradientButton>
          </div>
        </div>
        {copyState === "failed" && (
          <p className="lcw-field__error">Couldn&rsquo;t copy. Select the link text above.</p>
        )}
      </div>
    </Modal>
  )
}
