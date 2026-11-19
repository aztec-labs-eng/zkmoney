import { Icon } from "./Icon"
import { PrimaryGradientButton } from "./Buttons"
import { TopNavIconButton } from "./NavBars"

export interface InviteCardProps {
  title: string
  body: string
  /** The copy capsule's label, or its accessible name when `link` is shown. */
  copyLabel: string
  shareLabel: string
  onCopy: () => void
  onShare: () => void
  /**
   * "row" lays the card out in one line, the link in the copy capsule, as Wallet's Invite friends.
   * "button" is the whole card as one button with a chevron that calls `onOpen`, as the phone's
   * Invite friends; "sheet" is what it opens: the title centered over the link and a full-width Share.
   */
  layout?: "card" | "row" | "button" | "sheet"
  /** In the copy capsule in place of `copyLabel`, without its scheme. */
  link?: string
  /** On "row": Share is a round capsule with its glyph alone, `shareLabel` its accessible name. */
  shareIconOnly?: boolean
  /** On "button": opens the sheet. */
  onOpen?: () => void
  /** On "sheet": the close button in its corner, named `closeLabel`. */
  onClose?: () => void
  closeLabel?: string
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
  shareIconOnly = false,
  onOpen,
  onClose,
  closeLabel = "Close",
}: InviteCardProps) {
  const info = (
    <div className="zkm-invite-card__info">
      <span className="zkm-invite-card__icon">
        <Icon name="contacts-line" size={16} />
      </span>
      <span className="zkm-invite-card__text">
        <span className="zkm-invite-card__title">{title}</span>
        <span className="zkm-invite-card__body">{body}</span>
      </span>
    </div>
  )
  const copyButton = (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable zkm-invite-card__action"
      aria-label={link ? copyLabel : undefined}
      onClick={onCopy}
    >
      {link ? <span className="zkm-invite-card__link">{link}</span> : copyLabel}
      <Icon name="copy" size={16} className="zkm-invite-card__action-icon" />
    </button>
  )

  if (layout === "button")
    return (
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable zkm-invite-card zkm-invite-card--button"
        onClick={onOpen}
      >
        {info}
        <Icon name="chevron-right" size={16} className="zkm-invite-card__chevron" />
      </button>
    )

  if (layout === "sheet")
    return (
      <section className="zkm-invite-card zkm-invite-card--sheet">
        {onClose && (
          <span className="zkm-invite-card__close">
            <TopNavIconButton icon="x" ariaLabel={closeLabel} onClick={onClose} />
          </span>
        )}
        <span className="zkm-invite-card__text">
          <h2 className="zkm-invite-card__title">{title}</h2>
          <span className="zkm-invite-card__body">{body}</span>
        </span>
        {copyButton}
        <PrimaryGradientButton title={shareLabel} trailingIcon="share-box" onClick={onShare} />
      </section>
    )

  return (
    <section className={`zkm-invite-card zkm-invite-card--${layout}`}>
      {info}
      <div className="zkm-invite-card__actions">
        {copyButton}
        <button
          type="button"
          className={[
            "zkm-btn-reset zkm-pressable zkm-invite-card__action",
            shareIconOnly ? "zkm-invite-card__action--icon" : "zkm-invite-card__action--share",
          ].join(" ")}
          aria-label={shareIconOnly ? shareLabel : undefined}
          onClick={onShare}
        >
          {!shareIconOnly && shareLabel}
          <Icon name="share-box" size={shareIconOnly ? 16 : 14} />
        </button>
      </div>
    </section>
  )
}
