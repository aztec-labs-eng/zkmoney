import { Icon } from "./Icon"

export interface InviteCardProps {
  title: string
  body: string
  /** The copy capsule's label, or its accessible name when `link` is shown. */
  copyLabel: string
  shareLabel: string
  onCopy: () => void
  onShare: () => void
  /** "row" lays the card out in one line, the link in the copy capsule, as Wallet's Invite friends. */
  layout?: "card" | "row"
  /** In the copy capsule in place of `copyLabel`, without its scheme. */
  link?: string
  /** The link was just copied: the copy capsule's icon turns to a check. */
  copied?: boolean
}

/** A referral offer: a contacts glyph, a title over a line of copy, then Copy link and Share capsules. */
export function InviteCard({
  title,
  body,
  copyLabel,
  shareLabel,
  onCopy,
  onShare,
  layout = "card",
  link,
  copied = false,
}: InviteCardProps) {
  return (
    <section className={`zkm-invite-card zkm-invite-card--${layout}`}>
      <div className="zkm-invite-card__info">
        <span className="zkm-invite-card__icon">
          <Icon name="user-plus" size={16} />
        </span>
        <span className="zkm-invite-card__text">
          <span className="zkm-invite-card__title">{title}</span>
          <span className="zkm-invite-card__body">{body}</span>
        </span>
      </div>
      <div className="zkm-invite-card__actions">
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-hover zkm-invite-card__action"
          aria-label={link ? copyLabel : undefined}
          onClick={onCopy}
        >
          {link ? <span className="zkm-invite-card__link">{link}</span> : copyLabel}
          <Icon
            name={copied ? "check" : "copy"}
            size={16}
            className="zkm-invite-card__action-icon"
          />
        </button>
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-hover zkm-invite-card__action zkm-gradient-button"
          onClick={onShare}
        >
          {shareLabel}
          <Icon name="arrow-square-out" size={16} />
        </button>
      </div>
    </section>
  )
}
