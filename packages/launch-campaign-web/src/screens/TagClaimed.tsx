import { useEffect, useRef, useState } from "react"
import { INVITE_LINK_SOURCE_TYPE } from "../../lib/invite/constants"
import iconX from "../assets/icon-x.svg"
import {
  Backdrop,
  ConfettiBackdrop,
  GlassPill,
  GradientButton,
  VerifiedHeader,
} from "../components/Chrome"
import { ShareCard } from "../components/ShareCard"
import { SwitchTagLink } from "../components/SwitchTagLink"
import { displayInviteUrl, tagInviteUrl, useInviteUrl } from "../invites"
import { pingOncePerVisit } from "../lib/metrics"
import { pingWalletHandoff } from "../lib/walletHandoffMetrics"
import { FRIENDS_FOR_FREE_TAG } from "../../lib/rewards/constants"
import { openWalletHandoff, prepareWalletHandoff } from "../registration/walletHandoff"
import { depositDollars, registrationKind } from "../registration/registrationFee"
import { openXCompose } from "../share"
import { useApp } from "../state/app"

/**
 * Tag Claimed: replaces Tag Reserved once the invited friends the free tag asks for have reserved
 * a tag. What is left is activating the account, so Open wallet hands the wallet's onboarding the
 * earned route.
 */
export function TagClaimed() {
  const { user, tagEarned } = useApp()
  const [copied, setCopied] = useState(false)
  const revertTimer = useRef<number>(undefined)
  const { url: linkUrl, ready } = useInviteUrl(INVITE_LINK_SOURCE_TYPE.GENERAL_INVITE, user)
  useEffect(() => {
    pingOncePerVisit("campaign_tag_claimed_seen")
    void prepareWalletHandoff()
    return () => clearTimeout(revertTimer.current)
  }, [])
  if (!user) return null

  const inviteUrl = ready ? tagInviteUrl(linkUrl, user.handle) : ""
  const deposit = depositDollars(registrationKind(tagEarned))

  const copy = async () => {
    if (!ready) return
    clearTimeout(revertTimer.current)
    try {
      await navigator.clipboard.writeText(inviteUrl)
      setCopied(true)
      revertTimer.current = window.setTimeout(() => setCopied(false), 2000)
    } catch {
      // The visible link is selectable; nothing to add.
    }
  }

  return (
    <div className="lcw-screen lcw-verified">
      <Backdrop dim />
      <ConfettiBackdrop />
      <VerifiedHeader user={user} />
      <main className="lcw-verified__content">
        <p className="lcw-claimed__status">
          ✓ {FRIENDS_FOR_FREE_TAG} {FRIENDS_FOR_FREE_TAG === 1 ? "friend" : "friends"} joined
        </p>
        <h1 className="lcw-verified__headline">You&rsquo;re in</h1>
        <p className="lcw-verified__subhead">
          @{user.handle}.zk.money is yours.
          {deposit && (
            <>
              <br />
              Activate your account by depositing {deposit}.
            </>
          )}
        </p>
        <ShareCard handle={user.handle} label="I claimed my zk.money tag" />
        <div className="lcw-claimed__link">
          <div className="lcw-referral">
            <span className="lcw-referral__label">Your invite link</span>
            <span className="lcw-referral__value">
              {ready ? displayInviteUrl(inviteUrl) : "preparing your link…"}
            </span>
            <button
              className="lcw-referral__copy"
              onClick={() => void copy()}
              disabled={!ready}
              aria-label="Copy invite link"
              title={copied ? "Copied!" : undefined}
            >
              {copied ? (
                <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden>
                  <path
                    d="M4.5 10.5l3.6 3.6 7.4-8"
                    stroke="#56e79d"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              ) : (
                <svg width="16" height="16" viewBox="0 0 16 16" fill="#fdfdfd" aria-hidden>
                  <path d="M11 2H4a2 2 0 0 0-2 2v7h2V4h7V2Zm2 3H7a2 2 0 0 0-2 2v7c0 1.1.9 2 2 2h6a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2Z" />
                </svg>
              )}
            </button>
          </div>
        </div>
        <div className="lcw-verified__ctas">
          <GlassPill
            className="lcw-verified__share"
            disabled={!ready}
            onClick={() => openXCompose(inviteUrl)}
          >
            Share on <img src={iconX} alt="X" width={24} height={24} />
          </GlassPill>
          <GradientButton
            className="lcw-verified__open"
            onClick={() => {
              pingWalletHandoff({
                trigger: "click",
                account: "new",
                screen: "tag_claimed",
                kind: registrationKind(tagEarned),
              })
              void openWalletHandoff(user.handle, tagEarned)
            }}
          >
            Open wallet
          </GradientButton>
        </div>
        <SwitchTagLink />
      </main>
    </div>
  )
}
