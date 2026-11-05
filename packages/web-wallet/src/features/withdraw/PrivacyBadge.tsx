import {
  GradientText,
  Icon,
  PrimaryGradientButton,
  RowChevron,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"
import type { PrivacyRing, RingTone } from "./privacyRing"
import type { WalletPrivacy } from "./useWalletPrivacy"
import copy from "./PrivacyBadge.copy"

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

const QUESTIONS = (["used", "transactions", "named"] as const).map(
  (field) => [copy.questions[field].question, copy.questions[field].body, field] as const,
)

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
      <RowChevron />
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
            {copy.rated}
          </button>
          {onFresh && (
            <button type="button" className="zkm-btn-reset ww-deposit__link" onClick={onFresh}>
              {copy.fresh}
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
      label={copy.rated}
      className="ww-deposit-warning ww-deposit-sheet"
      onClose={onClose}
    >
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel={copy.close} onClick={onClose} />
      </div>
      <div className="ww-deposit-sheet__head">
        <PrivacyRingIcon ring={CLEAR} size={56} />
        <GradientText size={24} weight={700}>
          {copy.rated}
        </GradientText>
        <p>{copy.ratedBody}</p>
      </div>
      <span className="ww-privacy__legend">
        <span data-tone="clear">{copy.legend.clear}</span>
        <span data-tone="weak">{copy.legend.weak}</span>
        <span data-tone="direct">{copy.legend.direct}</span>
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
          {copy.levels.full}
          <small>{copy.levels.fullCount}</small>
        </span>
        <span className="ww-privacy__level">
          <PrivacyRingIcon ring={{ ...CLEAR, activity: "weak" }} size={16} />
          {copy.levels.partial}
          <small>{copy.levels.partialCount}</small>
        </span>
        <span className="ww-privacy__level" data-tone="direct">
          <PrivacyRingIcon ring={{ ...CLEAR, linked: "direct", activity: "weak" }} size={16} />
          {copy.levels.exposed}
          <small>{copy.levels.exposedCount}</small>
        </span>
      </div>
      <PrimaryGradientButton
        title={copy.gotIt}
        onClick={onClose}
        className="ww-deposit-sheet__cta"
      />
    </Modal>
  )
}
