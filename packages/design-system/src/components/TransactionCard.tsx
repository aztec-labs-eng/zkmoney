import type { ReactNode } from "react"
import { Icon, type IconName } from "./Icon"

/** Card types from the ULT-673 card library. The three paylink kinds share the link glyph. */
export type TransactionCardKind =
  | "withdrawal"
  | "deposit"
  | "send"
  | "receive"
  | "paylinkSend"
  | "paylinkReceive"
  | "paylinkRequest"

/**
 * processing — neutral clock disc, in-progress sub-label, no timestamp.
 * completed — type-coloured disc (or contact avatar), counterparty sub-label, timestamp.
 * cancelled — muted red struck disc, red struck-through amount, timestamp. Failed renders as cancelled.
 * active — actionable pending item: chip beside the amount, two-button action row.
 */
export type TransactionCardStatus = "processing" | "completed" | "cancelled" | "active"

export interface TransactionCardAction {
  title: string
  /** "neutral" = translucent capsule (secondary, left); "gradient" = brand capsule (primary, right). */
  actionStyle?: "neutral" | "gradient"
  onClick?: () => void
  disabled?: boolean
}

export interface TransactionCardProps {
  kind: TransactionCardKind
  status: TransactionCardStatus
  /** Fixed per type — never changes with status (wallet name, contact handle, "Sent via paylink"…). */
  title: string
  /** Verb while processing, counterparty when completed, "Cancelled" / address when cancelled. */
  subLabel?: string
  /** Signed amount string; "+" renders green, cancelled renders red struck-through regardless of sign. */
  amount: string
  /** Beneath the amount on terminal statuses. Ignored while processing. */
  timestamp?: string
  /** Status chip beside the amount on active cards ("You owe", "Owes you", "Unclaimed", "Unpaid"). */
  chip?: string
  /** Leading avatar override (contact cards); falls back to the type disc. */
  avatar?: ReactNode
  /** Two-button action row beneath the card body (active cards). */
  actions?: TransactionCardAction[]
  /** Disables the whole action row while one action is in flight. */
  actionsBusy?: boolean
  /** Trailing unread dot. Off by default; only the Notifications panel sets it. */
  unread?: boolean
  /** Interaction for the card body; the action buttons stay separate. */
  onClick?: () => void
  ariaLabel?: string
  className?: string
}

const KIND_ICON: Record<TransactionCardKind, IconName> = {
  withdrawal: "tray-withdraw",
  deposit: "tray-deposit",
  send: "send",
  receive: "receive",
  paylinkSend: "link",
  paylinkReceive: "link",
  paylinkRequest: "link",
}

function Disc({ kind, status }: { kind: TransactionCardKind; status: TransactionCardStatus }) {
  if (status === "processing") {
    return (
      <div className="zkm-txcard__disc zkm-txcard__disc--processing">
        <Icon name="clock" size={20} color="var(--text-secondary)" />
      </div>
    )
  }
  if (status === "cancelled") {
    return (
      <div className="zkm-txcard__disc zkm-txcard__disc--cancelled">
        <Icon name={KIND_ICON[kind]} size={18} color="var(--accent-pink)" />
      </div>
    )
  }
  return (
    <div className={`zkm-txcard__disc zkm-txcard__disc--${kind}`}>
      <Icon name={KIND_ICON[kind]} size={20} color="#fff" />
    </div>
  )
}

/**
 * The one transaction card (ULT-673 card library): leading type/status icon, title + sub-label,
 * amount with timestamp or status chip, optional action row and unread dot. Every surface that
 * lists a transaction renders this — no per-screen row implementations.
 */
export function TransactionCard({
  kind,
  status,
  title,
  subLabel,
  amount,
  timestamp,
  chip,
  avatar,
  actions = [],
  actionsBusy,
  unread,
  onClick,
  ariaLabel,
  className,
}: TransactionCardProps) {
  const credit = amount.trim().startsWith("+")
  const amountClass = [
    "zkm-txcard__amount",
    status === "cancelled"
      ? "zkm-txcard__amount--cancelled"
      : credit
      ? "zkm-txcard__amount--credit"
      : "",
  ]
    .filter(Boolean)
    .join(" ")
  const body = (
    <>
      {(status === "completed" || status === "active") && avatar ? (
        avatar
      ) : (
        <Disc kind={kind} status={status} />
      )}
      <div className="zkm-txcard__who">
        <span className="zkm-txcard__title">{title}</span>
        {subLabel && <span className="zkm-txcard__sub">{subLabel}</span>}
      </div>
      <div className="zkm-txcard__right">
        <span className={amountClass}>{amount}</span>
        {chip && (
          <span className="zkm-txcard__chip">
            {chip}
            <span className="zkm-txcard__chip-dot" aria-hidden />
          </span>
        )}
        {!chip && status !== "processing" && timestamp && (
          <span className="zkm-txcard__time">{timestamp}</span>
        )}
      </div>
      {unread && (
        <span className="zkm-txcard__unread" data-testid="txcard-unread" aria-label="Unread" />
      )}
    </>
  )
  return (
    <div
      className={["zkm-txcard", className].filter(Boolean).join(" ")}
      data-testid="transaction-card"
      data-kind={kind}
      data-status={status}
    >
      {onClick ? (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-txcard__top"
          aria-label={ariaLabel}
          onClick={onClick}
        >
          {body}
        </button>
      ) : (
        <div className="zkm-txcard__top">{body}</div>
      )}
      {actions.length > 0 && (
        <div className="zkm-txcard__actions">
          {actions.map((a) => (
            <button
              key={a.title}
              type="button"
              className={`zkm-btn-reset zkm-pressable zkm-txcard-action zkm-txcard-action--${
                a.actionStyle ?? "neutral"
              }`}
              disabled={actionsBusy || a.disabled}
              onClick={a.onClick}
            >
              {a.title}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
