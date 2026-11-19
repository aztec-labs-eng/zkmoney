import type { ReactNode } from "react"
import { Icon } from "./Icon"
import { ComingSoonPill } from "./Rows"
import { Shimmer, SkeletonBlock } from "./Effects"

export interface MenuListProps {
  children: ReactNode
  ariaLabel?: string
  /** "compact" is the settings list: 64px rows, a 32px disc, a lighter title and a muted value. */
  density?: "default" | "compact"
  /** "cards" draws each row as its own card, `--space-8` apart, as the ways to add funds. */
  layout?: "list" | "cards"
}

/** A card of `MenuListRow`s divided by hairlines, or with `layout="cards"` a stack of row cards. */
export function MenuList({
  children,
  ariaLabel,
  density = "default",
  layout = "list",
}: MenuListProps) {
  const className = [
    "zkm-menu-list",
    density === "compact" && "zkm-menu-list--compact",
    layout === "cards" && "zkm-menu-list--cards",
  ]
    .filter(Boolean)
    .join(" ")
  return (
    <ul className={className} aria-label={ariaLabel}>
      {children}
    </ul>
  )
}

export interface MenuListRowProps {
  /** Glyph in the 40px disc. */
  icon?: string
  /** In place of the icon disc, such as an avatar or a coin. */
  leading?: ReactNode
  title: string
  /** A small chip beside the title, as "Not in your contacts". */
  titleBadge?: string
  subtitle?: ReactNode
  /** Leads the subtitle line, such as a "New" `ComingSoonPill`. */
  badge?: ReactNode
  /** "positive" colors the subtitle green, for what an account earns. */
  subtitleTone?: "default" | "positive"
  /** Under the subtitle, such as a "3 pending" capsule. */
  footer?: ReactNode
  /** At the end, such as a balance. */
  value?: ReactNode
  /** An interactive control at the end, such as a `GradientToggle`; the row itself stays inert. */
  control?: ReactNode
  /** Default true when the row has `onClick`. */
  chevron?: boolean
  /** The row opens a page outside the wallet: an external-link mark replaces the chevron. */
  external?: boolean
  /** A section not open yet: labels at 60% opacity, no chevron, not interactive. */
  dimmed?: boolean
  /** The title and subtitle wrap onto more lines instead of ending in an ellipsis. */
  wrap?: boolean
  /** The Activity entry cards' spacing: 14px from the icon to the labels, 12px between the rest. */
  tight?: boolean
  onClick?: () => void
  ariaLabel?: string
  testId?: string
  /** On the `value`, for a test that reads the figure alone. */
  valueTestId?: string
  /** A balance still being read: the `value` shimmers and is marked busy; without a `value`, a
   * shimmering placeholder stands in for it. */
  valueBusy?: boolean
  /** On a phone the value and control move under the labels, across the row's full width. */
  stack?: boolean
  /** "brand" puts the glyph on the brand gradient tile, as the Portfolio account rows do. */
  iconTone?: "neutral" | "brand"
  /** A section not open yet: this label on a neutral pill at the end, no chevron, not interactive. */
  comingSoon?: string
  /** A row with `onClick` that cannot be used right now: a disabled button, faded, no chevron. */
  disabled?: boolean
}

/** One destination in a `MenuList`: icon disc, title over subtitle, value and chevron. */
export function MenuListRow({
  icon,
  leading,
  title,
  titleBadge,
  subtitle,
  badge,
  subtitleTone = "default",
  footer,
  value,
  control,
  chevron,
  external,
  dimmed,
  wrap,
  tight,
  onClick,
  ariaLabel,
  testId,
  valueTestId,
  valueBusy,
  iconTone = "neutral",
  comingSoon,
  stack,
  disabled = false,
}: MenuListRowProps) {
  const interactive = !!onClick && !dimmed && !comingSoon && control === undefined
  const subtitleLine = subtitle !== undefined && (
    <span
      className={
        subtitleTone === "positive"
          ? "zkm-menu-row__subtitle zkm-menu-row__subtitle--positive"
          : "zkm-menu-row__subtitle"
      }
    >
      {subtitle}
    </span>
  )
  const mark = external
    ? "share-box"
    : !dimmed && !comingSoon && !disabled && (chevron ?? interactive)
    ? "arrow-right-s-line"
    : undefined
  const body = (
    <>
      {leading ??
        (icon !== undefined &&
          (iconTone === "brand" ? (
            <span className="zkm-menu-row__icon zkm-menu-row__icon--brand zkm-on-brand">
              <Icon name={icon} size={20} color="var(--ink)" />
            </span>
          ) : (
            <span className="zkm-menu-row__icon">
              <Icon name={icon} size={20} />
            </span>
          )))}
      <span className="zkm-menu-row__labels">
        {titleBadge ? (
          <span className="zkm-menu-row__head">
            <span className="zkm-menu-row__title">{title}</span>
            <span className="zkm-menu-row__badge">{titleBadge}</span>
          </span>
        ) : (
          <span className="zkm-menu-row__title">{title}</span>
        )}
        {badge !== undefined ? (
          <span className="zkm-menu-row__subline">
            {badge}
            {subtitleLine}
          </span>
        ) : (
          subtitleLine
        )}
        {footer !== undefined && <span className="zkm-menu-row__footer">{footer}</span>}
      </span>
      {value !== undefined ? (
        <span
          className={valueBusy ? "zkm-menu-row__value zkm-glyph-shimmer" : "zkm-menu-row__value"}
          data-testid={valueTestId}
          aria-busy={valueBusy || undefined}
        >
          {value}
        </span>
      ) : (
        valueBusy && (
          <span className="zkm-menu-row__placeholder" aria-busy="true">
            <Shimmer>
              <SkeletonBlock width="100%" height={19} radius={6} />
            </Shimmer>
          </span>
        )
      )}
      {comingSoon && <ComingSoonPill label={comingSoon} tone="neutral" />}
      {control !== undefined && <span className="zkm-menu-row__control">{control}</span>}
      {mark && (
        <Icon
          name={mark}
          size={external ? 16 : 20}
          className={
            external ? "zkm-menu-row__chevron zkm-menu-row__external" : "zkm-menu-row__chevron"
          }
        />
      )}
    </>
  )
  const className = [
    "zkm-menu-row",
    dimmed && "zkm-menu-row--dimmed",
    wrap && "zkm-menu-row--wrap",
    tight && "zkm-menu-row--tight",
    footer !== undefined && "zkm-menu-row--footer",
    stack && "zkm-menu-row--stack",
    (comingSoon || (interactive && disabled)) && "zkm-menu-row--soon",
  ]
    .filter(Boolean)
    .join(" ")
  return (
    <li className="zkm-menu-list__item" data-testid={testId}>
      {interactive ? (
        <button
          type="button"
          className={`zkm-btn-reset ${className} zkm-menu-row--button`}
          aria-label={ariaLabel}
          disabled={disabled}
          onClick={onClick}
        >
          {body}
        </button>
      ) : (
        <div className={className}>{body}</div>
      )}
    </li>
  )
}
