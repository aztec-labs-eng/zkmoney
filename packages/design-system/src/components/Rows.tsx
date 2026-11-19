import type { CSSProperties, ReactNode } from "react"
import { GradientInitialAvatar } from "./Avatars"
import { IconCircle, RowChevron } from "./GlassCircle"
import { GradientText } from "./GradientText"
import { Icon } from "./Icon"

export interface SettingsRowProps {
  /** Leading icon inside a glass circle; omit to drop it. */
  icon?: string
  /** Custom leading node; takes precedence over `icon`. */
  leading?: ReactNode
  label: string
  labelSize?: number
  /** Secondary content under the label; the leading icon then aligns to the top. */
  description?: ReactNode
  disabled?: boolean
  onClick?: () => void
  /** Trailing view: RowChevron, GradientToggle, value text, pill… */
  trailing?: ReactNode
  className?: string
}

/** Settings/profile row: optional glass icon circle, label, arbitrary trailing view. Min height 44. */
export function SettingsRow({
  icon,
  leading,
  label,
  labelSize = 16,
  description,
  disabled = false,
  onClick,
  trailing,
  className,
}: SettingsRowProps) {
  const labelNode = (
    <span
      className="zkm-settings-row__label"
      style={{
        fontSize: labelSize,
        color: disabled ? "rgba(var(--ink-rgb), 0.4)" : "var(--text-primary)",
      }}
    >
      {label}
    </span>
  )
  const leadingNode = leading ?? (icon ? <IconCircle name={icon} /> : null)
  // The described row is a grid; its slots are wrapped so a stylesheet can place them.
  const content = description ? (
    <>
      {leadingNode && <span className="zkm-settings-row__leading">{leadingNode}</span>}
      {labelNode}
      <span className="zkm-settings-row__description">{description}</span>
      {trailing && <span className="zkm-settings-row__trailing">{trailing}</span>}
    </>
  ) : (
    <>
      {leadingNode}
      {labelNode}
      <span className="zkm-row-spacer" />
      {trailing}
    </>
  )
  const classes = [
    "zkm-settings-row",
    description ? "zkm-settings-row--described" : undefined,
    className,
  ]
  if (onClick && !disabled) {
    return (
      <button
        type="button"
        className={["zkm-btn-reset", ...classes].filter(Boolean).join(" ")}
        onClick={onClick}
      >
        {content}
      </button>
    )
  }
  return <div className={classes.filter(Boolean).join(" ")}>{content}</div>
}

export interface ContactRowProps {
  /** Handle ("@cyphergirl" or "cyphergirl.zk.money") or truncated L1 address. */
  tag: string
  /** L1 wallet label, or the name a user gave an L2 contact (shown over its full tag). */
  name?: string
  isL1?: boolean
  colors?: readonly [string, string]
  onClick?: () => void
  /** Optional avatar presentation; the default size and style remain unchanged. */
  avatarStyle?: CSSProperties
  /** Custom trailing content; defaults to the row chevron. */
  trailing?: ReactNode
  className?: string
}

/** How a contact row names a contact: its title and subtitle, and the text its avatar initial
 *  comes from. */
export function contactRowLabels({
  tag,
  name,
  isL1 = false,
}: Pick<ContactRowProps, "tag" | "name" | "isL1">): {
  title: string
  subtitle: string
  initialSource: string
  labeled: boolean
} {
  const handle = tag.replace(/^@/, "").split(".")[0]
  const label = name?.trim()
  // An L2 contact saves under its tag, or its messaging address before the tag resolves.
  const labeled = isL1
    ? !!label && label !== "External Wallet"
    : !!label && label !== handle && !/^0x[0-9a-f]+$/i.test(label)
  // An L1 row names the wallet over its address, "Ethereum wallet" when it has no name.
  return {
    title: labeled ? label! : isL1 ? "Ethereum wallet" : `@${handle}`,
    subtitle: isL1 ? tag : labeled ? `@${handle}.zk.money` : "zk.money",
    initialSource: labeled ? label! : tag.replace(/^@/, ""),
    labeled,
  }
}

/** Contact list row: gradient initial avatar, gradient handle, muted subtitle, trailing chevron. */
export function ContactRow({
  tag,
  name,
  isL1 = false,
  colors,
  onClick,
  avatarStyle,
  trailing,
  className,
}: ContactRowProps) {
  const {
    title,
    subtitle,
    initialSource,
    labeled: hasLabel,
  } = contactRowLabels({ tag, name, isL1 })
  return (
    <button
      type="button"
      className={["zkm-btn-reset zkm-contact-row", className].filter(Boolean).join(" ")}
      onClick={onClick}
    >
      <GradientInitialAvatar name={initialSource} colors={colors} size={44} style={avatarStyle} />
      <span className="zkm-contact-row__text">
        <GradientText
          size={16}
          weight={500}
          className={hasLabel || isL1 ? undefined : "zkm-contact-row__tag"}
        >
          {title}
        </GradientText>
        <span className="zkm-contact-row__subtitle">{subtitle}</span>
      </span>
      <span className="zkm-row-spacer" />
      {trailing ?? <RowChevron />}
    </button>
  )
}

export interface SearchResultRowProps {
  title: string
  subtitle: string
  onClick?: () => void
  className?: string
  /** "card" is New payment's result card on the page; default "overlay", the dark list over a keyboard. */
  variant?: "overlay" | "card"
  /** Replaces the placeholder dot, such as a `ContactAvatar`. */
  leading?: ReactNode
  /** After the labels, such as a `PrivacyRating`. */
  rating?: ReactNode
  /** Buttons at the end, such as Request and Send; a row with actions is never a button itself. */
  actions?: ReactNode
  /** A line under a hairline at the foot of the card, led by a caution glyph. */
  note?: ReactNode
  testId?: string
}

/** A search result: a tappable row, or with `actions` a card that offers what to do with the match. */
export function SearchResultRow({
  title,
  subtitle,
  onClick,
  className,
  variant = "overlay",
  leading,
  rating,
  actions,
  note,
  testId,
}: SearchResultRowProps) {
  const classes = [
    "zkm-search-row",
    variant === "card" && "zkm-search-row--card",
    note !== undefined && "zkm-search-row--noted",
    className,
  ]
  const body = (
    <>
      {leading ?? (
        <span className="zkm-search-row__avatar">
          <span className="zkm-search-row__dot" />
        </span>
      )}
      <span className="zkm-search-row__text">
        <span className="zkm-search-row__title">{title}</span>
        <span className="zkm-search-row__subtitle">{subtitle}</span>
      </span>
      {rating && <span className="zkm-search-row__rating">{rating}</span>}
      {actions && <span className="zkm-search-row__actions">{actions}</span>}
    </>
  )
  if (actions === undefined && note === undefined)
    return (
      <button
        type="button"
        className={["zkm-btn-reset", ...classes].filter(Boolean).join(" ")}
        onClick={onClick}
        data-testid={testId}
      >
        {body}
      </button>
    )
  return (
    <div
      className={[...classes, "zkm-search-row--stack"].filter(Boolean).join(" ")}
      data-testid={testId}
    >
      <div className="zkm-search-row__main">{body}</div>
      {note !== undefined && (
        <p className="zkm-search-row__note">
          <Icon name="alert-triangle" size={16} />
          <span>{note}</span>
        </p>
      )}
    </div>
  )
}

export interface ListRowProps {
  title: string
  subtitle: string
  /** Dims title/subtitle and drops the title gradient. */
  disabled?: boolean
  leading?: ReactNode
  trailing?: ReactNode
  /** Float the trailing node top-right (e.g. a ComingSoonPill) so the subtitle gets full width. */
  floatingTrailing?: boolean
  className?: string
}

/** Payment-method picker row: leading icon + gradient title/subtitle + trailing chrome. */
export function ListRow({
  title,
  subtitle,
  disabled = false,
  leading,
  trailing,
  floatingTrailing = false,
  className,
}: ListRowProps) {
  return (
    <div className={["zkm-list-row", className].filter(Boolean).join(" ")}>
      {leading}
      <span className="zkm-list-row__text">
        {disabled ? (
          <span className="zkm-list-row__title" style={{ color: "#565656" }}>
            {title}
          </span>
        ) : (
          <GradientText size={16} weight={500} className="zkm-list-row__title">
            {title}
          </GradientText>
        )}
        <span
          className="zkm-list-row__subtitle"
          style={disabled ? { color: "#565656" } : undefined}
        >
          {subtitle}
        </span>
      </span>
      {!floatingTrailing && <span className="zkm-row-spacer" />}
      {trailing && (
        <span className={floatingTrailing ? "zkm-list-row__floating-trailing" : undefined}>
          {trailing}
        </span>
      )}
    </div>
  )
}

/** "Coming soon" gradient capsule badge; `sm` tags a 14px title. */
export function ComingSoonPill({
  label = "Coming soon",
  size = "md",
  tone = "brand",
}: {
  label?: string
  /** Brand tone only; the neutral pill has one size. */
  size?: "md" | "sm"
  /** "neutral" is the gray pill on a side-navigation entry. */
  tone?: "brand" | "neutral"
}) {
  return (
    <span
      className={[
        "zkm-coming-soon",
        tone === "neutral" ? "zkm-coming-soon--neutral" : size === "sm" && "zkm-coming-soon--sm",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {label}
    </span>
  )
}
