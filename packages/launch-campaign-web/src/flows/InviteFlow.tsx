import { useEffect, useRef, useState } from "react"
import socialTelegram from "../assets/social-telegram.png"
import socialWhatsapp from "../assets/social-whatsapp.svg"
import socialSignal from "../assets/social-signal.svg"
import socialDiscord from "../assets/social-discord.svg"
import { XGlyph } from "../components/Chrome"
import { Modal } from "../components/Modal"
import { ShareCard } from "../components/ShareCard"
import { INVITE_LINK_SOURCE_TYPE } from "../../lib/invite/constants"
import { displayInviteUrl, useInviteUrl, useOgCardUrl } from "../invites"
import { freeTagWindowEndsAt } from "../registration/handoff"
import { sharePlatform, type SharePlatform } from "../share"
import { useApp } from "../state/app"

const GLYPH = 32

const PLATFORMS: Array<{ id: SharePlatform; name: string; icon: React.ReactNode; tint: string }> = [
  {
    id: "telegram",
    name: "Telegram",
    icon: <img src={socialTelegram} width={GLYPH} height={GLYPH} alt="" />,
    tint: "rgba(0,158,235,0.1)",
  },
  {
    id: "signal",
    name: "Signal",
    icon: <img src={socialSignal} width={GLYPH} height={GLYPH} alt="" />,
    tint: "rgba(58,118,240,0.1)",
  },
  {
    id: "discord",
    name: "Discord",
    icon: <img src={socialDiscord} width={GLYPH} height={GLYPH} alt="" />,
    tint: "rgba(88,101,242,0.1)",
  },
  {
    id: "whatsapp",
    name: "WhatsApp",
    icon: <img src={socialWhatsapp} width={GLYPH} height={GLYPH} alt="" />,
    tint: "rgba(0,215,101,0.1)",
  },
  { id: "x", name: "X.com", icon: <XGlyph size={GLYPH} />, tint: "rgba(255,255,255,0.1)" },
]

type CopyState = "idle" | "copied" | "failed"

function ReferralField({
  link,
  onCopy,
  state,
  disabled,
}: {
  link: string
  onCopy: () => void
  state: CopyState
  disabled?: boolean
}) {
  return (
    <div className="lcw-referral">
      <span className="lcw-referral__label">Referral link</span>
      <span className="lcw-referral__value">{link}</span>
      <button
        className="lcw-referral__copy"
        onClick={onCopy}
        disabled={disabled}
        aria-label="Copy referral link"
        title={state === "failed" ? "Copy failed. Select the link text instead." : undefined}
      >
        {state === "copied" ? (
          <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden>
            <path
              d="M4.5 10.5l3.6 3.6 7.4-8"
              stroke="#fdfdfd"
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
  )
}

/** Sign-ups through the user's links that earn the tag; the progress line counts against it. */
const FRIENDS_FOR_FREE_TAG = 3

const dayMonth = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric" })

/** Invite friends: the share card, the referral link, and the places to send it. */
export function InviteFlow() {
  const { user, closeFlow } = useApp()
  const [copyState, setCopyState] = useState<CopyState>("idle")
  const [platformNote, setPlatformNote] = useState<{ id: SharePlatform; label: string } | null>(
    null,
  )
  const { url: inviteUrl, ready } = useInviteUrl(INVITE_LINK_SOURCE_TYPE.GENERAL_INVITE, user)
  const ogCard = useOgCardUrl()
  const revertTimer = useRef<number>(undefined)
  const noteTimer = useRef<number>(undefined)
  useEffect(
    () => () => {
      clearTimeout(revertTimer.current)
      clearTimeout(noteTimer.current)
    },
    [],
  )
  if (!user) return null

  const link = ready ? displayInviteUrl(inviteUrl) : "preparing your link…"
  const friends = user.inviteCountGeneral + user.inviteCountShareOnX
  const deadline = freeTagWindowEndsAt(user.handle)

  // Revert timing is not specified in the frames; 2s pending eng confirmation (ULT-566).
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

  const onPlatform = async (platform: SharePlatform) => {
    if (!ready) return
    const result = await sharePlatform(platform, inviteUrl)
    const label =
      result === "copied" ? "✓ Copied!" : result === "copy-failed" ? "Copy failed" : null
    if (label) {
      setPlatformNote({ id: platform, label })
      clearTimeout(noteTimer.current)
      noteTimer.current = window.setTimeout(() => setPlatformNote(null), 2000)
    }
  }

  return (
    <Modal onClose={closeFlow}>
      <div className="lcw-invite">
        <div className="lcw-invite__head">
          <h2 className="lcw-invite__title">Invite friends</h2>
          <p className="lcw-invite__progress">
            {friends} of {FRIENDS_FOR_FREE_TAG} friends
            {deadline ? ` \u00b7 by ${dayMonth.format(deadline)}` : ""}
          </p>
        </div>
        <ShareCard user={user} ogImageUrl={ogCard.url} ogImagePending={ogCard.pending} />
        <div className="lcw-invite__share">
          <ReferralField
            link={link}
            onCopy={() => void copy()}
            state={copyState}
            disabled={!ready}
          />
          <div className="lcw-invite__targets">
            {PLATFORMS.map((platform) => (
              <button
                key={platform.id}
                className="lcw-invite__target"
                onClick={() => void onPlatform(platform.id)}
                disabled={!ready}
              >
                <span className="lcw-invite__logo" style={{ background: platform.tint }}>
                  {platform.icon}
                </span>
                <span>{platformNote?.id === platform.id ? platformNote.label : platform.name}</span>
              </button>
            ))}
          </div>
        </div>
        {copyState === "failed" && (
          <p className="lcw-field__error">Couldn&rsquo;t copy. Select the link text above.</p>
        )}
        <button className="lcw-invite__back" onClick={closeFlow}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
            <path
              d="M10 3.5 5.5 8l4.5 4.5"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          Back
        </button>
      </div>
    </Modal>
  )
}
