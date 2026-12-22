import type { ReactNode, Ref } from "react"
import { RowChevron } from "./GlassCircle"
import { Icon } from "./Icon"
import { Shimmer, SkeletonBlock } from "./Effects"

export interface RatePillProps {
  label: string
  size?: "md" | "sm" | "xs"
  title?: string
}

export function RatePill({ label, size = "md", title }: RatePillProps) {
  return (
    <span
      className={size === "md" ? "zkm-rate-pill" : `zkm-rate-pill zkm-rate-pill--${size}`}
      title={title}
    >
      {label}
    </span>
  )
}

export interface HoldingRowProps {
  icon: ReactNode
  title: ReactNode
  badge?: ReactNode
  subtitle?: ReactNode
  value?: ReactNode
  valueBusy?: boolean
  rate?: ReactNode
  onClick?: () => void
}

export function HoldingRow({
  icon,
  title,
  badge,
  subtitle,
  value,
  valueBusy,
  rate,
  onClick,
}: HoldingRowProps) {
  const body = (
    <>
      <span className="zkm-holding-row__icon">{icon}</span>
      <span className="zkm-holding-row__text">
        <span className="zkm-holding-row__name">
          <span className="zkm-holding-row__title">{title}</span>
          {badge}
        </span>
        {subtitle !== undefined && <span className="zkm-holding-row__subtitle">{subtitle}</span>}
      </span>
      {(value !== undefined || valueBusy || rate !== undefined) && (
        <span className="zkm-holding-row__end">
          {value !== undefined ? (
            <span
              className={
                valueBusy ? "zkm-holding-row__value zkm-glyph-shimmer" : "zkm-holding-row__value"
              }
              aria-busy={valueBusy || undefined}
            >
              {value}
            </span>
          ) : (
            valueBusy && (
              <span className="zkm-holding-row__placeholder" aria-busy="true">
                <Shimmer>
                  <SkeletonBlock width="100%" height={20} radius={6} />
                </Shimmer>
              </span>
            )
          )}
          {rate}
        </span>
      )}
    </>
  )
  if (!onClick) return <div className="zkm-holding-row">{body}</div>
  return (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable zkm-holding-row zkm-holding-row--button"
      onClick={onClick}
    >
      {body}
      <RowChevron />
    </button>
  )
}

export interface HoldingSelectProps {
  icon: ReactNode
  title: ReactNode
  rate?: ReactNode
  subtitle?: ReactNode
  changeLabel?: string
  onChange?: () => void
  expanded?: boolean
  changeRef?: Ref<HTMLButtonElement>
  changeTestId?: string
  ring?: boolean
}

export function HoldingSelect({
  icon,
  title,
  rate,
  subtitle,
  changeLabel,
  onChange,
  expanded,
  changeRef,
  changeTestId,
  ring = true,
}: HoldingSelectProps) {
  return (
    <div className={ring ? "zkm-holding-select" : "zkm-holding-select zkm-holding-select--plain"}>
      <span className="zkm-holding-row__icon">{icon}</span>
      <span className="zkm-holding-row__text">
        <span className="zkm-holding-row__name">
          <span className="zkm-holding-row__title">{title}</span>
          {rate}
        </span>
        {subtitle !== undefined && <span className="zkm-holding-row__subtitle">{subtitle}</span>}
      </span>
      {onChange && changeLabel && (
        <button
          ref={changeRef}
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-holding-select__change"
          aria-haspopup={expanded === undefined ? undefined : "listbox"}
          aria-expanded={expanded}
          data-testid={changeTestId}
          onClick={onChange}
        >
          {changeLabel}
          <Icon name={expanded ? "chevron-up" : "chevron-down"} size={14} />
        </button>
      )}
    </div>
  )
}
