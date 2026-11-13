import type { ReactNode } from "react"
import { Icon } from "./Icon"
import { ComingSoonPill } from "./Rows"

export interface MenuListProps {
  children: ReactNode
  ariaLabel?: string
  /** "compact" is the settings list: 64px rows, a 32px disc, a lighter title and a muted value. */
  density?: "default" | "compact"
}

/** A card of `MenuListRow`s divided by hairlines. */
export function MenuList({ children, ariaLabel, density = "default" }: MenuListProps) {
  return (
    <ul
      className={density === "compact" ? "zkm-menu-list zkm-menu-list--compact" : "zkm-menu-list"}
      aria-label={ariaLabel}
    >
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
  onClick?: () => void
  ariaLabel?: string
  testId?: string
  /** On the `value`, for a test that reads the figure alone. */
  valueTestId?: string
  /** Marks the `value` busy, as a balance that is still syncing. */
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
  subtitleTone = "default",
  footer,
  value,
  control,
  chevron,
  external,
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
  const interactive = !!onClick && !dimmed && !comingSoon && control === undefined
  const mark = external
    ? "share-box"
    : !dimmed && !comingSoon && (chevron ?? interactive)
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
        <span className="zkm-menu-row__title">{title}</span>
        {subtitle !== undefined && (
          <span
            className={
              subtitleTone === "positive"
                ? "zkm-menu-row__subtitle zkm-menu-row__subtitle--positive"
                : "zkm-menu-row__subtitle"
            }
          >
            {subtitle}
          </span>
        )}
        {footer !== undefined && <span className="zkm-menu-row__footer">{footer}</span>}
      </span>
      {value !== undefined && (
        <span
          className="zkm-menu-row__value"
          data-testid={valueTestId}
          aria-busy={valueBusy || undefined}
        >
          {value}
        </span>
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
    footer !== undefined && "zkm-menu-row--footer",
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
