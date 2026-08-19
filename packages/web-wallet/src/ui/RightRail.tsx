import { useNavigate } from "react-router-dom"
import { Icon, IconCircle } from "@obsidion/web-ds"
import { useProvingRun } from "../lib/provingActivity"
import { useCopy } from "./hooks"
import { useInviteCardDismissed } from "./prefs"

/**
 * Desktop right rail: proving banner (while a private submission runs), paylink promo,
 * Share your @tag, Invite friends (dismissible), iOS app release. Not rendered on mobile.
 */
export function RightRail({ handle, onShareTag }: { handle: string; onShareTag: () => void }) {
  const navigate = useNavigate()
  const { run, percent } = useProvingRun()
  const [inviteDismissed, dismissInvite] = useInviteCardDismissed()
  const referralCopy = useCopy()
  const referralDisplay = `invite.zk.money/?${handle}`
  const referralUrl = `https://invite.zk.money/?${handle}`

  const shareReferral = async () => {
    try {
      if (navigator.share) await navigator.share({ url: referralUrl })
      else await referralCopy.copy(referralUrl)
    } catch {
      /* user dismissed the share sheet */
    }
  }

  return (
    <>
      {run && (
        <div className="wws-card wws-proving" data-testid="proving-banner">
          <ProgressRing percent={percent} />
          <span className="wws-card__title wws-proving__label">{run.label}</span>
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable wws-pillbtn wws-pillbtn--sm"
            onClick={() => navigate(run.route)}
          >
            Open
          </button>
        </div>
      )}

      <button
        type="button"
        className="zkm-btn-reset zkm-pressable wws-card wws-promo"
        data-testid="rail-paylink-promo"
        onClick={() => navigate("/links/new")}
      >
        <div className="wws-promo__text">
          <span className="wws-card__title">Send money via paylink</span>
          <span className="wws-card__sub">
            Generate a shareable paylink. You can pay anyone, no account needed.
          </span>
        </div>
        <span className="wws-promo__coin" aria-hidden>
          zk
        </span>
      </button>

      <button
        type="button"
        className="zkm-btn-reset zkm-pressable wws-card wws-navcard"
        data-testid="rail-share-tag"
        onClick={onShareTag}
      >
        <IconCircle name="qr-code" />
        <div className="wws-navcard__text">
          <span className="wws-card__title">Share your @tag</span>
          <span className="wws-card__sub">Let your friend find you directly.</span>
        </div>
        <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
      </button>

      {!inviteDismissed && (
        <div className="wws-card wws-invite" data-testid="rail-invite">
          <div className="wws-invite__head">
            <span className="wws-card__title">Invite friends</span>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable"
              aria-label="Dismiss invite friends"
              onClick={dismissInvite}
            >
              <Icon name="x" size={16} color="var(--text-secondary)" />
            </button>
          </div>
          <div className="wws-invite__art" aria-hidden>
            <IconCircle name="gift" />
          </div>
          <div className="wws-invite__row">
            <span className="wws-card__sub">Referral link</span>
            <span className="wws-invite__link" data-testid="referral-link">
              {referralDisplay}
            </span>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable"
              aria-label="Copy referral link"
              onClick={() => void referralCopy.copy(referralUrl)}
            >
              <Icon name={referralCopy.copied ? "check" : "copy"} size={14} color="#fff" />
            </button>
          </div>
          <div className="wws-invite__actions">
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable wws-pillbtn wws-pillbtn--sm"
              onClick={() => void referralCopy.copy(referralUrl)}
            >
              {referralCopy.copied ? "Copied!" : "Copy link"}
            </button>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable wws-pillbtn wws-pillbtn--sm"
              onClick={() => void shareReferral()}
            >
              Share ↗
            </button>
          </div>
        </div>
      )}

      {/* Temporary marketing card — delete this block at iOS launch. Deliberately not dismissible. */}
      <div className="wws-card wws-navcard" data-testid="rail-ios">
        <span className="wws-ioscircle" aria-hidden>
          <AppleGlyph />
        </span>
        <div className="wws-navcard__text">
          <span className="wws-card__title">iOS app release</span>
          <span className="wws-card__sub">Coming out soon.</span>
        </div>
      </div>
    </>
  )
}

/** Determinate ring for the proving banner; the percent renders as in the frame ("%12"). */
function ProgressRing({ percent }: { percent: number }) {
  const r = 14
  const c = 2 * Math.PI * r
  return (
    <span className="wws-ring">
      <svg width="36" height="36" viewBox="0 0 36 36" aria-hidden>
        <circle cx="18" cy="18" r={r} stroke="rgba(255,255,255,.15)" strokeWidth="3" fill="none" />
        <circle
          cx="18"
          cy="18"
          r={r}
          stroke="url(#wws-ring-grad)"
          strokeWidth="3"
          fill="none"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - percent / 100)}
          transform="rotate(-90 18 18)"
        />
        <defs>
          <linearGradient id="wws-ring-grad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#A000FF" />
            <stop offset="100%" stopColor="#0099FF" />
          </linearGradient>
        </defs>
      </svg>
      <span className="wws-ring__pct">{`%${percent}`}</span>
    </span>
  )
}

function AppleGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="#fff" aria-hidden>
      <path d="M16.7 12.6c0-2 1.6-3 1.7-3.1-1-1.4-2.4-1.6-2.9-1.6-1.2-.1-2.4.7-3 .7-.6 0-1.6-.7-2.6-.7-1.3 0-2.6.8-3.3 2-1.4 2.4-.4 6 1 8 .7 1 1.5 2.1 2.5 2 1 0 1.4-.6 2.6-.6 1.2 0 1.5.6 2.6.6s1.8-1 2.4-2c.8-1.1 1.1-2.2 1.1-2.3 0 0-2.1-.8-2.1-3ZM14.7 6.6c.5-.7.9-1.6.8-2.6-.8 0-1.8.6-2.3 1.2-.5.6-1 1.6-.8 2.5.9.1 1.8-.4 2.3-1.1Z" />
    </svg>
  )
}
