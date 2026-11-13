import { Icon } from "./Icon"

export interface InviteCardProps {
  title: string
  body: string
  copyLabel: string
  shareLabel: string
  onCopy: () => void
  onShare: () => void
}

/** A referral offer: a contacts glyph, a title over a line of copy, then Copy link and Share capsules. */
export function InviteCard({
  title,
  body,
  copyLabel,
  shareLabel,
  onCopy,
  onShare,
}: InviteCardProps) {
  return (
    <section className="zkm-invite-card">
      <div className="zkm-invite-card__info">
        <span className="zkm-invite-card__icon">
          <Icon name="contacts-line" size={16} />
        </span>
        <span className="zkm-invite-card__text">
          <span className="zkm-invite-card__title">{title}</span>
          <span className="zkm-invite-card__body">{body}</span>
        </span>
      </div>
      <div className="zkm-invite-card__actions">
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-invite-card__action"
          onClick={onCopy}
        >
          {copyLabel}
          <Icon name="copy" size={16} className="zkm-invite-card__action-icon" />
        </button>
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-invite-card__action zkm-invite-card__action--share"
          onClick={onShare}
        >
          {shareLabel}
          <Icon name="share-box" size={14} />
        </button>
      </div>
    </section>
  )
}
