import type { ReactNode } from "react"
import { Shimmer, SkeletonBlock } from "./Effects"

export interface VaultCardProps {
  /** The vault's coin, 40px. */
  icon: ReactNode
  /** The vault's asset, as "USDS". */
  title: ReactNode
  /** Beside the title, such as a `ComingSoonPill` reading "New". */
  badge?: ReactNode
  /** Under the title: the rate's name, as "Sky Savings Rate". */
  subtitle?: ReactNode
  /** At the top right, such as a `RatePill size="sm"`. */
  rate?: ReactNode
  /** What the vault holds, large. */
  value?: ReactNode
  /**
   * A figure still being read: the `value` shimmers and is marked busy; without a `value`, a
   * shimmering placeholder stands in for it.
   */
  valueBusy?: boolean
  /** Under the value, as "+$11.20 earned so far". */
  note?: ReactNode
  /** "positive" sets the note in green, for what the vault has earned. */
  noteTone?: "positive" | "muted"
  /** Makes the card a button, as one that opens the vault's details. */
  onClick?: () => void
  /** Names the button when the card's text alone does not. */
  ariaLabel?: string
  testId?: string
}

/** One Savings vault as a card: its coin, name and rate on top, what it holds and has earned below. */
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
