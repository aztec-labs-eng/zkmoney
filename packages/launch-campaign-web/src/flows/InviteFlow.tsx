import { useEffect, useRef, useState } from "react"
import iconX from "../assets/icon-x.svg"
import { GlassPill, GradientButton } from "../components/Chrome"
import { Modal } from "../components/Modal"
import { ShareCard } from "../components/ShareCard"
import { FRIENDS_FOR_FREE_TAG } from "../../lib/rewards/constants"
import { INVITE_LINK_SOURCE_TYPE } from "../../lib/invite/constants"
import { displayInviteUrl, tagInviteUrl, useInviteUrl } from "../invites"
import { FREE_TAG_WINDOW_MS, freeTagWindowEndsAt } from "../registration/handoff"
import { openXCompose } from "../share"
import { useApp } from "../state/app"
import { useInvalidateAdmission } from "../state/useAdmission"
import { deadlineFormat } from "../screens/Waitlist"

type CopyState = "idle" | "copied" | "failed"

/** Invite friends: the share card, the tag's referral link, and the two ways to send it. */
export function InviteFlow() {
  const { user, closeFlow, friendsReserved } = useApp()
  const [copyState, setCopyState] = useState<CopyState>("idle")
  const { url: linkUrl, ready } = useInviteUrl(INVITE_LINK_SOURCE_TYPE.GENERAL_INVITE, user)
  const revertTimer = useRef<number>(undefined)
  useEffect(() => () => clearTimeout(revertTimer.current), [])
  // The credited-friends count is checked here more than anywhere else, and the admission poll
  // that carries it only refires every few minutes: refetch it as the sheet opens.
  const invalidateAdmission = useInvalidateAdmission()
  useEffect(() => void invalidateAdmission(), [invalidateAdmission])
  if (!user) return null

  const inviteUrl = ready ? tagInviteUrl(linkUrl, user.handle) : ""
  // Same value the CLAIM TAG BEFORE pill quotes: the local hint, or the full hold from now.
  const deadline = freeTagWindowEndsAt(user.handle) ?? Date.now() + FREE_TAG_WINDOW_MS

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
    <Modal onClose={closeFlow}>
      <div className="lcw-invite">
        <div className="lcw-invite__head">
          <h2 className="lcw-invite__title">Invite friends</h2>
          <p className="lcw-invite__progress">
            {friendsReserved} of {FRIENDS_FOR_FREE_TAG}{" "}
            {FRIENDS_FOR_FREE_TAG === 1 ? "friend" : "friends"} · by{" "}
            {deadlineFormat.format(deadline)}
          </p>
          <p className="lcw-invite__rule">
            Counts once a friend opens your link and reserves a tag. Signing in alone doesn&rsquo;t.
          </p>
        </div>
        <div className="lcw-invite__group">
          <ShareCard handle={user.handle} label="I reserved my zk.money tag" />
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
            Share on <img src={iconX} alt="X" width={24} height={24} />
          </GradientButton>
        </div>
        {copyState === "failed" && (
          <p className="lcw-field__error">Couldn&rsquo;t copy. Select the link text above.</p>
        )}
      </div>
    </Modal>
  )
}
