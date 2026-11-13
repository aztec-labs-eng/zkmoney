import { Icon } from "./Icon"

export interface InviteLinkRowProps {
  title: string
  body: string
  /** The link as shown, without its scheme. Undefined while it is still being made. */
  link?: string
  /** Shown in the link field while `link` is undefined. */
  pendingLabel: string
  /** Names the link field's copy action for screen readers. */
  copyLabel: string
  copied: boolean
  onCopy: () => void
  shareLabel: string
  onShare: () => void
}

/** A card row offering a link to share: icon and copy, the link in a copy field, and Share. */
export function InviteLinkRow({
  title,
  body,
  link,
  pendingLabel,
  copyLabel,
  copied,
  onCopy,
  shareLabel,
  onShare,
}: InviteLinkRowProps) {
  return (
    <div className="zkm-invite-link-row">
      <div className="zkm-invite-link-row__info">
        <span className="zkm-invite-link-row__icon" aria-hidden>
          <Icon name="contacts-line" size={16} />
        </span>
        <span className="zkm-invite-link-row__text">
          <span className="zkm-invite-link-row__title">{title}</span>
          <span className="zkm-invite-link-row__body">{body}</span>
        </span>
      </div>
      <div className="zkm-invite-link-row__actions">
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-invite-link-row__link"
          aria-label={copyLabel}
          disabled={!link}
          onClick={onCopy}
        >
          <span className="zkm-invite-link-row__url">{link ?? pendingLabel}</span>
          <Icon name={copied ? "check" : "file-copy"} size={16} />
        </button>
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-invite-link-row__share"
          disabled={!link}
          onClick={onShare}
        >
          {shareLabel}
          <Icon name="share-box" size={14} />
        </button>
      </div>
    </div>
  )
}
