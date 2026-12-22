import type { ReactNode } from "react"
import { Shimmer, SkeletonBlock } from "./Effects"

export interface VaultCardProps {
  icon: ReactNode
  title: ReactNode
  badge?: ReactNode
  subtitle?: ReactNode
  rate?: ReactNode
  value?: ReactNode
  valueBusy?: boolean
  note?: ReactNode
  noteTone?: "positive" | "muted"
  onClick?: () => void
  ariaLabel?: string
  testId?: string
}

export function VaultCard({
  icon,
  title,
  badge,
  subtitle,
  rate,
  value,
  valueBusy,
  note,
  noteTone = "muted",
  onClick,
  ariaLabel,
  testId,
}: VaultCardProps) {
  const body = (
    <>
      <span className="zkm-vault-card__head">
        <span className="zkm-vault-card__icon">{icon}</span>
        <span className="zkm-vault-card__text">
          <span className="zkm-vault-card__name">
            <span className="zkm-vault-card__title">{title}</span>
            {badge}
          </span>
          {subtitle !== undefined && <span className="zkm-vault-card__subtitle">{subtitle}</span>}
        </span>
        {rate !== undefined && <span className="zkm-vault-card__rate">{rate}</span>}
      </span>
      <span className="zkm-vault-card__amount">
        {value !== undefined ? (
          <span
            className={
              valueBusy ? "zkm-vault-card__value zkm-glyph-shimmer" : "zkm-vault-card__value"
            }
            aria-busy={valueBusy || undefined}
          >
            {value}
          </span>
        ) : (
          valueBusy && (
            <span className="zkm-vault-card__placeholder" aria-busy="true">
              <Shimmer>
                <SkeletonBlock width="100%" height={38} radius={8} />
              </Shimmer>
            </span>
          )
        )}
        {note !== undefined && (
          <span className="zkm-vault-card__note" data-tone={noteTone}>
            {note}
          </span>
        )}
      </span>
    </>
  )
  if (!onClick)
    return (
      <div className="zkm-vault-card" data-testid={testId}>
        {body}
      </div>
    )
  return (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable zkm-hover zkm-vault-card zkm-vault-card--button"
      aria-label={ariaLabel}
      data-testid={testId}
      onClick={onClick}
    >
      {body}
    </button>
  )
}
