import { useEffect, useRef, useState } from "react"
import gift from "../assets/gift.png"
import socialTelegram from "../assets/social-telegram.png"
import socialWhatsapp from "../assets/social-whatsapp.svg"
import socialSignal from "../assets/social-signal.svg"
import socialDiscord from "../assets/social-discord.svg"
import socialReddit from "../assets/social-reddit.svg"
import { GradientButton, XGlyph } from "../components/Chrome"
import { Modal } from "../components/Modal"
import { INVITE_LINK_SOURCE_TYPE } from "../../lib/invite/constants"
import { displayInviteUrl, useInviteUrl } from "../invites"
import { sharePlatform, type SharePlatform } from "../share"
import { useApp } from "../state/app"

const PLATFORMS: Array<{ id: SharePlatform; name: string; icon: React.ReactNode; tint: string }> = [
  { id: "x", name: "X.com", icon: <XGlyph size={44} />, tint: "rgba(255,255,255,0.1)" },
  {
    id: "telegram",
    name: "Telegram",
    icon: <img src={socialTelegram} width="44" height="44" alt="" />,
    tint: "rgba(0,158,235,0.1)",
  },
  {
    id: "whatsapp",
    name: "WhatsApp",
    icon: <img src={socialWhatsapp} width="44" height="44" alt="" />,
    tint: "rgba(0,215,101,0.1)",
  },
  {
    id: "signal",
    name: "Signal",
    icon: <img src={socialSignal} width="44" height="44" alt="" />,
    tint: "rgba(58,118,240,0.1)",
  },
  {
    id: "discord",
    name: "Discord",
    icon: <img src={socialDiscord} width="42" height="42" alt="" />,
    tint: "rgba(88,101,242,0.1)",
  },
  {
    id: "reddit",
    name: "Reddit",
    icon: <img src={socialReddit} width="44" height="44" alt="" />,
    tint: "rgba(255,87,0,0.1)",
  },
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

/** ULT-566: referral link + 6-platform share sheet. The row never locks into a completed state. */
export function InviteFlow() {
  const { user, closeFlow } = useApp()
  const [step, setStep] = useState<"entry" | "share">("entry")
  const [copyState, setCopyState] = useState<CopyState>("idle")
  const [platformNote, setPlatformNote] = useState<{ id: SharePlatform; label: string } | null>(
    null,
  )
  const { url: inviteUrl, ready } = useInviteUrl(INVITE_LINK_SOURCE_TYPE.GENERAL_INVITE, user)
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

  if (step === "share") {
    return (
      <Modal onClose={closeFlow}>
        <div className="lcw-sharesheet">
          <h2>Share</h2>
          <div className="lcw-sharesheet__grid">
            {PLATFORMS.map((platform) => (
              <button
                key={platform.id}
                className="lcw-sharesheet__item"
                onClick={() => void onPlatform(platform.id)}
                disabled={!ready}
              >
                <span className="lcw-sharesheet__logo" style={{ background: platform.tint }}>
                  {platform.icon}
                </span>
                <span>{platformNote?.id === platform.id ? platformNote.label : platform.name}</span>
              </button>
            ))}
          </div>
          <ReferralField link={link} onCopy={() => void copy()} state={copyState} disabled={!ready} />
          {copyState === "failed" && (
            <p className="lcw-field__error">Couldn&rsquo;t copy. Select the link text above.</p>
          )}
        </div>
      </Modal>
    )
  }

  return (
    <Modal onClose={closeFlow}>
      <div className="lcw-invite">
        <p className="lcw-share__badge">Queue jump</p>
        <h2 className="lcw-share__title">Invite friends</h2>
        <p className="lcw-share__subtext">
          Show your support for private payments by sharing your invitation.
        </p>
        <div className="lcw-invite__art">
          <img className="lcw-invite__gift" src={gift} alt="" />
          <span className="lcw-verify__chip lcw-invite__chip">
            <span className="lcw-verify__chip-icon">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="#fdfdfd" aria-hidden>
                <path d="M15 2a4 4 0 0 1 3.46 6H21a1 1 0 0 1 1 1v4h-2v8a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-8H2V9a1 1 0 0 1 1-1h2.54A4 4 0 0 1 12 3.35 3.98 3.98 0 0 1 15 2Zm-4 11H6v7h5v-7Zm7 0h-5v7h5v-7Zm-7-5H4v3h7V8Zm9 0h-7v3h7V8ZM9 4a2 2 0 0 0-.15 4H11V6a2 2 0 0 0-2-2Zm6 0a2 2 0 0 0-2 2v2h2.15A2 2 0 0 0 15 4Z" />
              </svg>
            </span>
            <span className="lcw-verify__chip-text">
              <b>Invite friends</b>
              <i>Queue jump each</i>
            </span>
          </span>
        </div>
        <ReferralField link={link} onCopy={() => void copy()} state={copyState} disabled={!ready} />
        {copyState === "failed" && (
          <p className="lcw-field__error">Couldn&rsquo;t copy. Select the link text above.</p>
        )}
        <div className="lcw-invite__buttons">
          <button
            className="lcw-btn-glass lcw-invite__copy"
            onClick={() => void copy()}
            disabled={!ready}
          >
            {copyState === "copied"
              ? "✓ Copied!"
              : copyState === "failed"
                ? "Copy failed"
                : "Copy link"}
          </button>
          <GradientButton
            className="lcw-invite__share"
            onClick={() => setStep("share")}
            disabled={!ready}
          >
            Share
          </GradientButton>
        </div>
      </div>
    </Modal>
  )
}
