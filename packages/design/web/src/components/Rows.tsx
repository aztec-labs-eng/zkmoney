import type { CSSProperties, ReactNode } from "react"
import { GradientInitialAvatar } from "./Avatars"
import { ContactAvatar } from "./ContactAvatar"
import { IconCircle, RowChevron } from "./GlassCircle"
import { GradientText } from "./GradientText"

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
  /** Whether the person is in the contact book: a saved zk.money contact is indigo, anyone not
   *  saved is grey. An L1 wallet shows the wallet tile either way. Default true. */
  saved?: boolean
  onClick?: () => void
  /** Optional avatar presentation; the default size and style remain unchanged. */
  avatarStyle?: CSSProperties
  /** Custom trailing content; defaults to the row chevron. */
  trailing?: ReactNode
  /** In place of `onClick`: only the avatar and name open the contact, and the row itself is not
   *  a button, so `trailing` can hold its own. */
  onOpen?: () => void
  /** Names what `onOpen` does, such as "Open chat with @ada". */
  openLabel?: string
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
  const labeled = isL1 ? !!label : !!label && label !== handle && !/^0x[0-9a-f]+$/i.test(label)
  // An L1 row names the wallet over its address, "Ethereum wallet" when it has no name.
  return {
    title: labeled ? label! : isL1 ? "Ethereum wallet" : `@${handle}`,
    subtitle: isL1 ? tag : labeled ? `@${handle}.zk.money` : "zk.money",
    initialSource: labeled ? label! : tag.replace(/^@/, ""),
    labeled,
  }
}

/** Contact list row: initial avatar (grey for someone not saved) or an L1 wallet's wallet tile,
 *  gradient handle, muted subtitle, trailing chevron. */
export function ContactRow({
  tag,
  name,
  isL1 = false,
  saved = true,
  onClick,
  avatarStyle,
  trailing,
  onOpen,
  openLabel,
  className,
}: ContactRowProps) {
  const {
    title,
    subtitle,
    initialSource,
    labeled: hasLabel,
  } = contactRowLabels({ tag, name, isL1 })
  const who = (
    <>
      {isL1 ? (
        <ContactAvatar kind="wallet" name={initialSource} size={40} />
      ) : (
        <GradientInitialAvatar
          name={initialSource}
          tone={saved ? "friend" : "other"}
          size={40}
          style={avatarStyle}
        />
      )}
      <span className="zkm-contact-row__text">
        <GradientText
          size="var(--row-40-title-size)"
          weight={500}
          className={hasLabel || isL1 ? undefined : "zkm-contact-row__tag"}
        >
          {title}
        </GradientText>
        <span className="zkm-contact-row__subtitle">{subtitle}</span>
      </span>
    </>
  )
  if (onOpen && !onClick)
    return (
      <div className={["zkm-contact-row", className].filter(Boolean).join(" ")}>
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-contact-row__open"
          aria-label={openLabel}
          onClick={onOpen}
        >
          {who}
        </button>
        <span className="zkm-row-spacer" />
        {trailing ?? <RowChevron />}
      </div>
    )
  return (
    <button
      type="button"
      className={["zkm-btn-reset zkm-contact-row", className].filter(Boolean).join(" ")}
      onClick={onClick}
    >
      {who}
      <span className="zkm-row-spacer" />
      {trailing ?? <RowChevron />}
    </button>
  )
}

export interface ContactStatusRowProps {
  /** Sits in the avatar's 40px column, such as a spinner or an icon circle. */
  leading: ReactNode
  title: string
  subtitle?: string
  /** A secondary title, for a status that waits, such as a lookup. */
  muted?: boolean
  className?: string
}

/** A status in a contact row's place, such as a lookup or a miss: the same avatar column, text and
 *  height as `ContactRow`, with nothing to tap, so swapping one for the other moves nothing. With
 *  no subtitle the title sits centred on the leading mark. */
export function ContactStatusRow({
  leading,
  title,
  subtitle,
  muted,
  className,
}: ContactStatusRowProps) {
  const heading = (
    <span className="zkm-contact-row__status" data-muted={muted || undefined}>
      {title}
    </span>
  )
  return (
    <div
      className={["zkm-contact-row zkm-contact-row--status", className].filter(Boolean).join(" ")}
    >
      <span className="zkm-contact-row__leading">{leading}</span>
      {subtitle ? (
        <span className="zkm-contact-row__text">
          {heading}
          <span className="zkm-contact-row__subtitle">{subtitle}</span>
        </span>
      ) : (
        <span className="zkm-contact-row__text zkm-contact-row__text--single">
          {/* Two empty lines hold a contact's height; the title sits centred over them. */}
          <span className="zkm-contact-row__sizer" aria-hidden>
            <span className="zkm-contact-row__status">{"\u00a0"}</span>
            <span className="zkm-contact-row__subtitle">{"\u00a0"}</span>
          </span>
          {heading}
        </span>
      )}
    </div>
  )
}

export interface SearchResultRowProps {
  title: string
  subtitle: string
  onClick?: () => void
  className?: string
}

/** Tappable search-result row with placeholder dot avatar on a dark translucent card. */
export function SearchResultRow({ title, subtitle, onClick, className }: SearchResultRowProps) {
  return (
    <button
      type="button"
      className={["zkm-btn-reset zkm-search-row", className].filter(Boolean).join(" ")}
      onClick={onClick}
    >
      <span className="zkm-search-row__avatar">
        <span className="zkm-search-row__dot" />
      </span>
      <span className="zkm-search-row__text">
        <span className="zkm-search-row__title">{title}</span>
        <span className="zkm-search-row__subtitle">{subtitle}</span>
      </span>
    </button>
  )
}

export interface ListRowProps {
  title: string
  subtitle: ReactNode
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
          <GradientText
            size="var(--row-40-title-size)"
            weight={500}
            className="zkm-list-row__title"
          >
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
