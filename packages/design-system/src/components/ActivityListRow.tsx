import { GradientInitialAvatar, type GradientInitialAvatarProps } from "./Avatars"
import { ActivityRowMenu } from "./ActivityRowMenu"
import type { ActionMenuAction } from "./ActionMenu"
import { useActivityRowVariant, type ActivityListRowVariant } from "./ActivityRowVariantContext"
import { Icon } from "./Icon"
import { StatusBadge, type StatusBadgeStyle } from "./StatusPill"

export type TransactionRowAction = Omit<ActionMenuAction, "separatorBefore">

export type { ActivityListRowVariant } from "./ActivityRowVariantContext"

const AVATAR_SIZE: Record<ActivityListRowVariant, number> = { card: 44, compact: 36, split: 40 }

export interface ActivityListRowProps {
  counterparty: string
  /** Gold badge text next to the name (e.g. "Requested"). */
  counterpartyBadge?: string
  /** Pre-formatted timestamp line (e.g. "Today, 11:15"). */
  timestamp: string
  /** Signed amount string; a "+" prefix renders green. */
  amount: string
  /** Status label under the amount (Pending / Unclaimed / Unpaid / Claimed / Migrated / You owe / Failed / Needs recovery / Funds not sent / Recovered / Cancelled / Cancelling / Reclaiming / Reclaimed / Expired / Paid, and a deposit's Awaiting funds / Receiving / Crediting / Deposit failed). */
  statusLabel?: StatusLabel
  /** Initial avatar data; defaults to `counterparty`. */
  avatar?: Pick<GradientInitialAvatarProps, "name" | "colors">
  /** Icon name rendered on a brand-gradient disc instead of the initial avatar (e.g. "link", "wallet"). */
  avatarIcon?: string
  /** Actions below a card or in the trailing rail of a split row. */
  actions?: TransactionRowAction[]
  /** A settled, successful row shows a check when it has no remaining actions. */
  completed?: boolean
  /** Optional interaction for the informational top area; action buttons remain separate. */
  onClick?: () => void
  ariaLabel?: string
  className?: string
  /** Compact rows use their detail target in place of inline actions. */
  variant?: ActivityListRowVariant
}

export const STATUS_STYLE = {
  "Failed": "failed",
  "Deposit failed": "failed",
  "Expired": "failed",
  "Needs recovery": "failed",
  // A received payment the network reverted.
  "Not received": "failed",
  "Funds not sent": "failed",
  "Cancelled": "cancelled",
  "Recovered": "cancelled",
  "Reclaimed": "cancelled",
  // A link refunded before the row recorded which recovery ran.
  "Refunded": "cancelled",
  "Owes you": "request",
  "You owe": "request",
  "Pending": "pending",
  // A withdrawal between the burn and the payout: still in flight, so the pending orange.
  "Releasing": "pending",
  // A Savings move's burn, the same leg in the move's words.
  "Moving to Savings": "pending",
  "Moving to Main Account": "pending",
  "Swapping": "pending",
  // A deposit on its way in.
  "Awaiting funds": "pending",
  "Receiving": "pending",
  "Crediting": "pending",
  // A paylink refund on its way back to the creator.
  "Cancelling": "pending",
  "Reclaiming": "pending",
  // Money has arrived but is not credited yet — the same in-flight orange a deposit row wears,
  // since that is the deposit this row stands in for.
  "Payment detected": "pending",
  "Migrated": "pending",
  "Unclaimed": "awaitingClaim",
  "Unpaid": "awaitingClaim",
  "Paid": "paid",
  "Claimed": "paid",
} as const satisfies Record<string, StatusBadgeStyle>

/** A row label this component draws a badge for. Callers type their label maps with it. */
export type StatusLabel = keyof typeof STATUS_STYLE

/**
 * The badge style a row label draws, or undefined for a label this component styles no badge for —
 * in which case the row renders NO badge and the state goes invisible. Exported so callers can pin
 * the labels they emit in a test rather than discovering the silence in the UI.
 */
export function statusBadgeStyle(label: string): StatusBadgeStyle | undefined {
  return (STATUS_STYLE as Record<string, StatusBadgeStyle | undefined>)[label]
}

/**
 * Activity-feed transaction row card: avatar + counterparty + timestamp on the
 * left, amount + status badge on the right, with optional actions.
 */
export function ActivityListRow({
  counterparty,
  counterpartyBadge,
  timestamp,
  amount,
  statusLabel,
  avatar,
  avatarIcon,
  actions = [],
  completed = false,
  onClick,
  ariaLabel,
  className,
  variant: explicitVariant,
}: ActivityListRowProps) {
  const contextVariant = useActivityRowVariant()
  const variant = explicitVariant ?? contextVariant
  const size = AVATAR_SIZE[variant]
  const compact = variant === "compact"
  const split = variant === "split"
  const rowActions = compact && onClick ? [] : actions
  const menuActions = rowActions.length
    ? rowActions
    : onClick
    ? [{ title: "View details", icon: "eye", onClick }]
    : []
  const credit = amount.trim().startsWith("+")
  const badgeStyle = statusLabel ? statusBadgeStyle(statusLabel) : undefined
  const avatarNode = avatar ? (
    <GradientInitialAvatar {...avatar} size={size} />
  ) : avatarIcon ? (
    <div className="zkm-avatar__disc zkm-activity-row__glyph" style={{ width: size, height: size }}>
      <Icon name={avatarIcon} size={20} color="#fff" />
    </div>
  ) : (
    <GradientInitialAvatar name={counterparty} size={size} />
  )
  const top = (
    <>
      {avatarNode}
      <div className="zkm-activity-row__who">
        <div className="zkm-activity-row__name-line">
          <span
            className={
              // Long titles (addresses, sentences) get a readable shrink floor; see styles.css.
              counterparty.length > 8
                ? "zkm-activity-row__name zkm-activity-row__name--long"
                : "zkm-activity-row__name"
            }
          >
            {counterparty}
          </span>
          {counterpartyBadge && (
            <span className="zkm-activity-row__name-badge">{counterpartyBadge}</span>
          )}
        </div>
        <span className="zkm-activity-row__time">{timestamp}</span>
      </div>
      <div className="zkm-activity-row__right">
        <span
          className="zkm-activity-row__amount"
          style={credit ? { color: "var(--accent-green)" } : undefined}
        >
          {amount}
        </span>
        {statusLabel && badgeStyle && (
          <StatusBadge
            label={statusLabel}
            badgeStyle={badgeStyle}
            variant={compact || split ? "text" : "pill"}
          />
        )}
      </div>
    </>
  )
  return (
    <div
      className={[
        "zkm-activity-row",
        compact && "zkm-activity-row--compact",
        split && "zkm-activity-row--split",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {onClick ? (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-activity-row__top"
          aria-label={ariaLabel}
          onClick={onClick}
        >
          {top}
        </button>
      ) : (
        <div className="zkm-activity-row__top">{top}</div>
      )}
      {split && (
        <div className="zkm-activity-row__end">
          {rowActions.length > 0 || !completed ? (
            <ActivityRowMenu label={counterparty} actions={menuActions} />
          ) : (
            <span className="zkm-activity-row__done" role="img" aria-label="Done">
              <Icon name="check" size={22} />
            </span>
          )}
        </div>
      )}
      {!split && rowActions.length > 0 && (
        <div className="zkm-activity-row__actions">
          {rowActions.map((a) => (
            <button
              key={a.title}
              type="button"
              className={`zkm-btn-reset zkm-pressable zkm-activity-action zkm-activity-action--${
                a.actionStyle ?? "neutral"
              }`}
              onClick={a.onClick}
              disabled={a.disabled}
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
