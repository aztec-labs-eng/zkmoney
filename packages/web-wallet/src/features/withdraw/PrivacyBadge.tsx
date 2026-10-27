import { GradientText, Icon, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"
import type { PrivacyRing, RingTone } from "./privacyRing"
import type { WalletPrivacy } from "./useWalletPrivacy"

const TONE_COLOR: Record<RingTone, string> = {
  clear: "#56e79d",
  weak: "#f5c542",
  direct: "#fe708b",
  unknown: "#6b6f80",
}

/** Three arcs clockwise from the top: linked to you, onchain activity, public identity. */
export function PrivacyRingIcon({ ring, size = 18 }: { ring: PrivacyRing; size?: number }) {
  const r = 7
  const arc = (from: number) => {
    const point = (deg: number) => {
      const rad = ((deg - 90) * Math.PI) / 180
      return `${9 + r * Math.cos(rad)} ${9 + r * Math.sin(rad)}`
    }
    return `M ${point(from + 8)} A ${r} ${r} 0 0 1 ${point(from + 112)}`
  }
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden>
      {[ring.linked, ring.activity, ring.identity].map((tone, i) => (
        <path
          key={i}
          d={arc(i * 120)}
          stroke={TONE_COLOR[tone]}
          strokeWidth={3}
          strokeLinecap="round"
        />
      ))}
    </svg>
  )
}

const QUESTIONS = [
  ["Used with zk.money?", "Sending to a wallet you deposited from links the two.", "used"],
  ["Has transactions?", "An address with no history has nothing to link to.", "transactions"],
  ["Publicly named?", "ENS names, exchanges and known apps show who receives.", "named"],
] as const

/** A saved wallet's ring and label; hovering opens what each segment found. */
export function PrivacyBadge({
  privacy,
  onRated,
  onFresh,
}: {
  privacy: WalletPrivacy
  onRated: () => void
  onFresh?: () => void
}) {
  return (
    <span className="ww-privacy" data-level={privacy.level}>
      <PrivacyRingIcon ring={privacy.ring} />
      <span className="ww-privacy__label">{privacy.level}</span>
      <Icon name="chevron-right" size={12} color="var(--text-secondary)" />
      <span className="ww-privacy__pop" role="tooltip" onClick={(e) => e.stopPropagation()}>
        <b>
          <PrivacyRingIcon ring={privacy.ring} />
          {privacy.level}
        </b>
        {QUESTIONS.map(([question, , field], i) => (
          <span key={field} className="ww-privacy__row">
            <PrivacyRingIcon
              ring={{
                linked: i === 0 ? privacy.ring.linked : "unknown",
                activity: i === 1 ? privacy.ring.activity : "unknown",
                identity: i === 2 ? privacy.ring.identity : "unknown",
              }}
              size={14}
            />
            {question}
            <small>{privacy[field]}</small>
          </span>
        ))}
        <span className="ww-privacy__actions">
          <button type="button" className="zkm-btn-reset ww-move-landing__all" onClick={onRated}>
            <Icon name="info-circle" size={12} />
            How privacy is rated
          </button>
          {onFresh && (
            <button type="button" className="zkm-btn-reset ww-deposit__link" onClick={onFresh}>
              Use a fresh address
            </button>
          )}
        </span>
      </span>
    </span>
  )
}

const CLEAR: PrivacyRing = { linked: "clear", activity: "clear", identity: "clear" }

/** What the ring's segments ask, and how their answers add up to a label. */
export function PrivacyRatedModal({ onClose }: { onClose: () => void }) {
  return (
    <Modal
      variant="bare"
      label="How privacy is rated"
      className="ww-deposit-warning ww-deposit-sheet"
      onClose={onClose}
    >
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
      </div>
      <div className="ww-deposit-sheet__head">
        <PrivacyRingIcon ring={CLEAR} size={56} />
        <GradientText size={24} weight={700}>
          How privacy is rated
        </GradientText>
        <p>The ring rates the privacy level of each segment by answering a specific question.</p>
      </div>
      <span className="ww-privacy__legend">
        <span data-tone="clear">Clear</span>
        <span data-tone="weak">At risk</span>
        <span data-tone="direct">Exposed</span>
      </span>
      <div className="ww-deposit-coin__rows ww-privacy__questions">
        {QUESTIONS.map(([question, body], i) => (
          <span key={question} className="ww-privacy__question">
            <PrivacyRingIcon
              ring={{
                linked: i === 0 ? "clear" : "unknown",
                activity: i === 1 ? "clear" : "unknown",
                identity: i === 2 ? "clear" : "unknown",
              }}
              size={20}
            />
            <span>
              <b>{question}</b>
              <small>{body}</small>
            </span>
          </span>
        ))}
      </div>
      <div className="ww-deposit-coin__rows ww-privacy__questions">
        <span className="ww-privacy__level">
          <PrivacyRingIcon ring={CLEAR} size={16} />
          Fully private<small>3 green</small>
        </span>
        <span className="ww-privacy__level">
          <PrivacyRingIcon ring={{ ...CLEAR, activity: "weak" }} size={16} />
          Highly, partly or low<small>1 to 3 gold or grey</small>
        </span>
        <span className="ww-privacy__level" data-tone="direct">
          <PrivacyRingIcon ring={{ ...CLEAR, linked: "direct", activity: "weak" }} size={16} />
          Exposed<small>1 or more pink</small>
        </span>
      </div>
      <PrimaryGradientButton title="Got it" onClick={onClose} className="ww-deposit-sheet__cta" />
    </Modal>
  )
}
