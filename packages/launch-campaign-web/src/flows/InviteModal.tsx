import { useRef, useState } from "react"
import { useApp } from "../state/AppContext"
import { invite as copy, referralLink } from "../copy"
import { ModalShell } from "../components/Modal"
import gift from "../assets/gift.webp"
import copyStack from "../assets/icons/copy-stack.svg"
import xLogo from "../assets/icons/x-logo.svg"
import logoTelegram from "../assets/logo-telegram.png"
import logoWhatsapp from "../assets/logo-whatsapp.svg"
import logoSignal from "../assets/logo-signal.svg"
import logoDiscord from "../assets/logo-discord.png"
import logoReddit from "../assets/logo-reddit.svg"

// Per-platform compose behavior beyond the WhatsApp reference is unspecified (ULT-566 out of
// scope): platforms with a web share endpoint open it with the invite message; Signal and Discord
// have none, so those copy the link instead.
function platformAction(platform: (typeof copy.platforms)[number], link: string, message: string): (() => void) | "copy" {
  const url = `https://${link}`
  switch (platform) {
    case "X.com":
      return () => window.open(`https://x.com/intent/post?text=${encodeURIComponent(message)}`, "_blank", "noopener")
    case "Telegram":
      return () =>
        window.open(
          `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(message)}`,
          "_blank",
          "noopener",
        )
    case "WhatsApp":
      return () => window.open(`https://wa.me/?text=${encodeURIComponent(message)}`, "_blank", "noopener")
    case "Reddit":
      return () =>
        window.open(
          `https://www.reddit.com/submit?url=${encodeURIComponent(url)}&title=${encodeURIComponent(message)}`,
          "_blank",
          "noopener",
        )
    case "Signal":
    case "Discord":
      return "copy"
  }
}

const PLATFORM_ICONS: Record<(typeof copy.platforms)[number], { src: string; className?: string }> = {
  "X.com": { src: xLogo, className: "lc-sheet-grid__glass" },
  Telegram: { src: logoTelegram },
  WhatsApp: { src: logoWhatsapp },
  Signal: { src: logoSignal },
  Discord: { src: logoDiscord, className: "lc-sheet-grid__full" },
  Reddit: { src: logoReddit },
}

function ReferralField({ onCopy, copied }: { onCopy: () => void; copied: boolean }) {
  const { user } = useApp()
  return (
    <button type="button" className="lc-referral" onClick={onCopy}>
      <span className="lc-referral__label">{copy.fieldLabel}</span>
      <span className="lc-referral__value">
        {referralLink(user.handle)}
        {copied ? <span className="lc-field__check">✓</span> : <img src={copyStack} alt="" width={14} height={14} />}
      </span>
    </button>
  )
}

/** ULT-566 — referral link + copy state + the 6-platform share sheet. The row in Queue Actions
 *  keeps counting joins and never locks into a completed state. */
export function InviteModal() {
  const app = useApp()
  const [view, setView] = useState<"main" | "sheet">("main")
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const link = referralLink(app.user.handle)
  const message = copy.inviteMessage(`https://${link}`)

  // "✓ Copied!" revert timing isn't in the frames; 2s pending eng confirmation (flagged in ULT-566).
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(`https://${link}`)
    } catch {
      // Clipboard unavailable — leave the field selectable.
    }
    setCopied(true)
    clearTimeout(copyTimer.current)
    copyTimer.current = setTimeout(() => setCopied(false), 2000)
  }

  if (view === "sheet") {
    return (
      <ModalShell onClose={app.closeModal} className="lc-sheet-modal">
        <h2 className="lc-modal-title">{copy.sheetTitle}</h2>
        <div className="lc-sheet-grid">
          {copy.platforms.map((p) => {
            const action = platformAction(p, link, message)
            const icon = PLATFORM_ICONS[p]
            return (
              <button
                key={p}
                type="button"
                className="lc-sheet-grid__item"
                onClick={action === "copy" ? copyLink : action}
              >
                <span className={["lc-sheet-grid__circle", icon.className].filter(Boolean).join(" ")}>
                  <img src={icon.src} alt="" />
                </span>
                <span>{p}</span>
              </button>
            )
          })}
        </div>
        <ReferralField onCopy={copyLink} copied={copied} />
      </ModalShell>
    )
  }

  return (
    <ModalShell onClose={app.closeModal} className="lc-invite">
      <p className="lc-badge-mono">{copy.badge}</p>
      <h2 className="lc-modal-title">{copy.title}</h2>
      <p className="lc-modal-body">{copy.subtext}</p>
      <div className="lc-invite__gift">
        <img className="lc-invite__gift-img" src={gift} alt="" />
        <span className="lc-verify__chip">
          <span className="lc-verify__chip-icon">🎁</span>
          <span className="lc-verify__chip-text">
            <strong>{copy.chipTitle}</strong>
            <span>{copy.chipSubtext}</span>
          </span>
        </span>
      </div>
      <ReferralField onCopy={copyLink} copied={copied} />
      <div className="lc-invite__buttons">
        <button type="button" className="lc-glass-btn" onClick={copyLink}>
          {copied ? copy.copiedCta : copy.copyCta}
        </button>
        <button type="button" className="lc-cta lc-cta--gradient" onClick={() => setView("sheet")}>
          {copy.shareCta}
        </button>
      </div>
    </ModalShell>
  )
}
