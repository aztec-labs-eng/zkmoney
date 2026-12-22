import type { CSSProperties, ReactNode } from "react"
import { GradientInitialAvatar } from "./Avatars"
import { ContactAvatar } from "./ContactAvatar"
import { IconCircle, RowChevron } from "./GlassCircle"
import { GradientText } from "./GradientText"

export interface SettingsRowProps {
  icon?: string
  leading?: ReactNode
  label: string
  labelSize?: number
  description?: ReactNode
  disabled?: boolean
  onClick?: () => void
  trailing?: ReactNode
  className?: string
}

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
  tag: string
  name?: string
  isL1?: boolean
  saved?: boolean
  onClick?: () => void
  avatarStyle?: CSSProperties
  trailing?: ReactNode
  onOpen?: () => void
  openLabel?: string
  className?: string
}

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
  const labeled = isL1 ? !!label : !!label && label !== handle && !/^0x[0-9a-f]+$/i.test(label)
  return {
    title: labeled ? label! : isL1 ? "Ethereum wallet" : `@${handle}`,
    subtitle: isL1 ? tag : labeled ? `@${handle}.zk.money` : "zk.money",
    initialSource: labeled ? label! : tag.replace(/^@/, ""),
    labeled,
  }
}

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
  leading: ReactNode
  title: string
  subtitle?: string
  muted?: boolean
  className?: string
}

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
  disabled?: boolean
  leading?: ReactNode
  trailing?: ReactNode
  floatingTrailing?: boolean
  className?: string
}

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

export function ComingSoonPill({
  label = "Coming soon",
  size = "md",
  tone = "brand",
}: {
  label?: string
  size?: "md" | "sm"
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
