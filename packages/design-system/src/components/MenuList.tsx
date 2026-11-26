import type { ReactNode } from "react"
import { Icon } from "./Icon"
import { ComingSoonPill } from "./Rows"
import { Shimmer, SkeletonBlock } from "./Effects"

export interface MenuListProps {
  children: ReactNode
  ariaLabel?: string
}

/** A card of `MenuListRow`s divided by hairlines. */
export function MenuList({ children, ariaLabel }: MenuListProps) {
  return (
    <ul className="zkm-menu-list" aria-label={ariaLabel}>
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
  subtitle?: ReactNode
  /** Leads the subtitle line, such as a "New" `ComingSoonPill`. */
  badge?: ReactNode
  /** "positive" colors the subtitle green, for what an account earns. */
  subtitleTone?: "default" | "positive"
  /** At the end, such as a balance. */
  value?: ReactNode
  /** Default true when the row has `onClick`. */
  chevron?: boolean
  /** A section not open yet: labels at 60% opacity, no chevron, not interactive. */
  dimmed?: boolean
  /** The title and subtitle wrap onto more lines instead of ending in an ellipsis. */
  wrap?: boolean
  onClick?: () => void
  ariaLabel?: string
  testId?: string
  /** On the `value`, for a test that reads the figure alone. */
  valueTestId?: string
  /** A balance still being read: the `value` shimmers and is marked busy; without a `value`, a
   * shimmering placeholder stands in for it. */
  valueBusy?: boolean
  /** "brand" puts the glyph on the brand gradient tile, as the Portfolio account rows do. */
  iconTone?: "neutral" | "brand"
  /** A section not open yet: this label on a neutral pill at the end, no chevron, not interactive. */
  comingSoon?: string
}

/** One destination in a `MenuList`: icon disc, title over subtitle, value and chevron. */
export function MenuListRow({
  icon,
  leading,
  title,
  subtitle,
  badge,
  subtitleTone = "default",
  value,
  chevron,
  dimmed,
  wrap,
  onClick,
  ariaLabel,
  testId,
  valueTestId,
  valueBusy,
  iconTone = "neutral",
  comingSoon,
}: MenuListRowProps) {
  const interactive = !!onClick && !dimmed && !comingSoon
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
        <span className="zkm-menu-row__title">{title}</span>
        {badge !== undefined ? (
          <span className="zkm-menu-row__subline">
            {badge}
            {subtitleLine}
          </span>
        ) : (
          subtitleLine
        )}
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
      {!dimmed && !comingSoon && (chevron ?? interactive) && (
        <Icon name="arrow-right-s-line" size={20} className="zkm-menu-row__chevron" />
      )}
    </>
  )
  const className = ["zkm-menu-row", dimmed && "zkm-menu-row--dimmed", wrap && "zkm-menu-row--wrap"]
    .filter(Boolean)
    .join(" ")
  return (
    <li className="zkm-menu-list__item" data-testid={testId}>
      {interactive ? (
        <button
          type="button"
          className={`zkm-btn-reset ${className} zkm-menu-row--button`}
          aria-label={ariaLabel}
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
