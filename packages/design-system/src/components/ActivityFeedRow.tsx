import type { ReactNode } from "react"
import { Shimmer, SkeletonBlock } from "./Effects"
import { Icon } from "./Icon"
import type { TransactionRowAction } from "./ActivityListRow"

/** The tint of a glyph tile: funds leaving, arriving, or moving between the user's accounts. */
export type ActivityTileTone = "out" | "in" | "move"

/** A row's amount: "in" green, "out" primary, "muted" while in progress, "failed" struck through. */
export type ActivityAmountTone = "in" | "out" | "muted" | "failed"

export interface ActivityFeedRowProps {
  title: string
  /** The time, or what the row is doing instead, such as "Sending…" or "Failed · 09:12". */
  subtitle: string
  /** Signed, such as "-$45.00". */
  amount: string
  amountTone?: ActivityAmountTone
  /** Glyph on a tinted 44px tile. */
  icon?: string
  tone?: ActivityTileTone
  /** In place of the glyph tile, such as a vault's coin or a chain's mark, 44px. */
  leading?: ReactNode
  /** A small mark on the tile's corner. */
  badge?: "progress" | "failed"
  /** The badge for screen readers, such as "In progress". */
  badgeLabel?: string
  /** Buttons under the row, for a row that needs the user, such as Recover. */
  actions?: readonly TransactionRowAction[]
  onClick?: () => void
  ariaLabel?: string
  testId?: string
}

function TileBadge({ badge, label }: { badge: "progress" | "failed"; label?: string }) {
  return (
    <span
      className={`zkm-feed-row__badge zkm-feed-row__badge--${badge}`}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {badge === "failed" ? (
        <Icon name="x" size={10} strokeWidth={3} />
      ) : (
        <span className="zkm-spinner-icon">
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <path
              d="M8.5 5A3.5 3.5 0 1 1 5 1.5"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </span>
      )}
    </span>
  )
}

/** One entry of the activity feed: a tile, what happened over when, and the amount. */
export function ActivityFeedRow({
  title,
  subtitle,
  amount,
  amountTone = "out",
  icon,
  tone = "out",
  leading,
  badge,
  badgeLabel,
  actions = [],
  onClick,
  ariaLabel,
  testId,
}: ActivityFeedRowProps) {
  const body = (
    <>
      <span className="zkm-feed-row__tile-wrap">
        {leading ?? (
          <span className={`zkm-feed-row__tile zkm-feed-row__tile--${tone}`}>
            {icon && <Icon name={icon} size={20} />}
          </span>
        )}
        {badge && <TileBadge badge={badge} label={badgeLabel} />}
      </span>
      <span className="zkm-feed-row__text">
        <span className="zkm-feed-row__title">{title}</span>
        <span className="zkm-feed-row__subtitle">{subtitle}</span>
      </span>
      <span className={`zkm-feed-row__amount zkm-feed-row__amount--${amountTone}`}>{amount}</span>
    </>
  )
  return (
    <div className="zkm-feed-row" data-testid={testId}>
      {onClick ? (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-feed-row__main"
          aria-label={ariaLabel}
          onClick={onClick}
        >
          {body}
        </button>
      ) : (
        <div className="zkm-feed-row__main">{body}</div>
      )}
      {actions.length > 0 && (
        <div className="zkm-activity-row__actions">
          {actions.map((a) => (
            <button
              key={a.title}
              type="button"
              className={`zkm-btn-reset zkm-pressable zkm-activity-action zkm-activity-action--${
                a.actionStyle ?? "neutral"
              }`}
              disabled={a.isLoading || a.isDisabled}
              aria-busy={a.isLoading || undefined}
              onClick={a.onClick}
            >
              {a.icon && <Icon name={a.icon} size={16} />}
              {a.title}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * The feed while it loads: a date label over `rows` placeholders the size of an
 * `ActivityFeedRow`, spaced as loaded rows are, so nothing moves when the feed arrives. `label`
 * false drops the date label, for a short list that is not grouped by day.
 */
export function ActivityFeedSkeleton({
  rows = 5,
  label = true,
}: {
  rows?: number
  label?: boolean
}) {
  return (
    <Shimmer className="zkm-feed-skeleton">
      {label && (
        <div className="zkm-section-header zkm-section-header--muted">
          <SkeletonBlock width={48} height={17} />
        </div>
      )}
      <div className="zkm-feed-skeleton__list">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="zkm-feed-row">
            <div className="zkm-feed-row__main">
              <SkeletonBlock width={44} height={44} radius={22} />
              <span className="zkm-feed-row__text">
                <SkeletonBlock width={140} height={14} />
                <SkeletonBlock width={80} height={11} />
              </span>
              <SkeletonBlock width={64} height={14} />
            </div>
          </div>
        ))}
      </div>
    </Shimmer>
  )
}
