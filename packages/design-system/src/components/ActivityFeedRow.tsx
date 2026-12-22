import type { ReactNode } from "react"
import { Shimmer, SkeletonBlock } from "./Effects"
import { Icon } from "./Icon"
import { TileBadge } from "./TileBadge"
import type { TransactionRowAction } from "./ActivityListRow"

export type ActivityAmountTone = "in" | "out" | "muted" | "failed" | "words"

export interface ActivityFeedRowProps {
  title: string
  subtitle: string
  amount: string
  amountTone?: ActivityAmountTone
  amountDetail?: string
  icon?: string
  leading?: ReactNode
  badge?: "progress" | "failed" | "waiting" | "recovery"
  badgeLabel?: string
  actions?: readonly TransactionRowAction[]
  trailingActions?: readonly TransactionRowAction[]
  onClick?: () => void
  ariaLabel?: string
  testId?: string
  leaving?: "later" | "now" | "held"
}

function ActionButton({ action }: { action: TransactionRowAction }) {
  return (
    <button
      type="button"
      className={[
        "zkm-btn-reset zkm-pressable zkm-hover zkm-activity-action",
        action.actionStyle === "gradient" ? "zkm-gradient-button" : "zkm-activity-action--neutral",
      ]
        .filter(Boolean)
        .join(" ")}
      disabled={action.isLoading || action.isDisabled}
      aria-busy={action.isLoading || undefined}
      onClick={action.onClick}
    >
      {action.icon && <Icon name={action.icon} size={16} />}
      {action.title}
    </button>
  )
}

export function ActivityFeedRow({
  title,
  subtitle,
  amount,
  amountTone = "out",
  amountDetail,
  icon,
  leading,
  badge,
  badgeLabel,
  actions = [],
  trailingActions = [],
  onClick: click,
  ariaLabel,
  testId,
  leaving,
}: ActivityFeedRowProps) {
  const onClick = leaving ? undefined : click
  const pills = leaving ? [] : trailingActions
  const below = leaving ? [] : actions
  const lead = (
    <>
      <span className="zkm-feed-row__tile-wrap">
        {leading ?? (
          <span className="zkm-feed-row__tile">{icon && <Icon name={icon} size={20} />}</span>
        )}
        {badge && <TileBadge state={badge} label={badgeLabel} />}
      </span>
      <span className="zkm-feed-row__text">
        <span className="zkm-feed-row__title">{title}</span>
        <span className="zkm-feed-row__subtitle">{subtitle}</span>
      </span>
    </>
  )
  const amountText = (
    <span className={`zkm-feed-row__amount zkm-feed-row__amount--${amountTone}`}>{amount}</span>
  )
  const figure =
    amountDetail === undefined ? (
      amountText
    ) : (
      <span className="zkm-feed-row__figure">
        {amountText}
        <span className="zkm-feed-row__amount-detail">{amountDetail}</span>
      </span>
    )
  const main = (body: ReactNode) =>
    onClick ? (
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
    )
  return (
    <div
      className={
        leaving
          ? `zkm-feed-row zkm-feed-row--leaving zkm-feed-row--leaving-${leaving}`
          : "zkm-feed-row"
      }
      data-testid={testId}
    >
      {pills.length > 0 ? (
        <div className="zkm-feed-row__line">
          {main(lead)}
          <span className="zkm-feed-row__pills">
            {pills.map((a) => (
              <ActionButton key={a.title} action={a} />
            ))}
          </span>
          {figure}
        </div>
      ) : (
        main(
          <>
            {lead}
            {figure}
          </>,
        )
      )}
      {below.length > 0 && (
        <div className="zkm-activity-row__actions">
          {below.map((a) => (
            <ActionButton key={a.title} action={a} />
          ))}
        </div>
      )}
    </div>
  )
}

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
      <div className="zkm-row-group">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="zkm-feed-row">
            <div className="zkm-feed-row__main">
              <SkeletonBlock width={40} height={40} radius={20} />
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
