import type { ReactNode } from "react"
import { Icon } from "./Icon"
import { ComingSoonPill } from "./Rows"
import { Shimmer, SkeletonBlock } from "./Effects"

export interface MenuListProps {
  children: ReactNode
  ariaLabel?: string
  density?: "default" | "compact"
}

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
  icon?: string
  leading?: ReactNode
  title: string
  titleBadge?: ReactNode
  subtitle?: ReactNode
  badge?: ReactNode
  subtitleTone?: "default" | "positive"
  footer?: ReactNode
  value?: ReactNode
  control?: ReactNode
  action?: ReactNode
  chevron?: boolean
  external?: boolean
  dimmed?: boolean
  wrap?: boolean
  tight?: boolean
  onClick?: () => void
  ariaLabel?: string
  testId?: string
  valueTestId?: string
  valueBusy?: boolean
  stack?: boolean
  iconTone?: "neutral" | "brand"
  comingSoon?: string
}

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
  action,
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
    ? "arrow-square-out"
    : !dimmed && !comingSoon && (chevron ?? interactive)
    ? "chevron-right"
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
            {typeof titleBadge === "string" ? (
              <span className="zkm-menu-row__badge">{titleBadge}</span>
            ) : (
              titleBadge
            )}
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
      {action !== undefined ? (
        <span className="zkm-menu-row__value zkm-menu-row__action">{action}</span>
      ) : value !== undefined ? (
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
          size={16}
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
    comingSoon && "zkm-menu-row--coming-soon",
    wrap && "zkm-menu-row--wrap",
    tight && "zkm-menu-row--tight",
    footer !== undefined && "zkm-menu-row--footer",
    stack && "zkm-menu-row--stack",
  ]
    .filter(Boolean)
    .join(" ")
  return (
    <li className="zkm-menu-list__item" data-testid={testId}>
      {interactive && action !== undefined ? (
        <div className={`${className} zkm-menu-row--with-action`}>
          <button
            type="button"
            className="zkm-btn-reset zkm-hover zkm-menu-row__open"
            aria-label={ariaLabel ?? title}
            onClick={onClick}
          />
          {body}
        </div>
      ) : interactive ? (
        <button
          type="button"
          className={`zkm-btn-reset zkm-hover ${className} zkm-menu-row--button`}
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
