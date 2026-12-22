import type { KeyboardEvent } from "react"
import { Spinner } from "./Effects"

export interface PaymentBubbleAction {
  label: string
  onClick: () => void
  primary?: boolean
  disabled?: boolean
  loading?: boolean
}

export interface PaymentBubbleProps {
  side: "out" | "in"
  label: string
  amount: string
  note?: string
  meta: string
  metaTone?: "default" | "error"
  struck?: boolean
  actions?: readonly PaymentBubbleAction[]
  onOpen?: () => void
  openLabel?: string
}

export function PaymentBubble({
  side,
  label,
  amount,
  note,
  meta,
  metaTone = "default",
  struck = false,
  actions,
  onOpen,
  openLabel,
}: PaymentBubbleProps) {
  const open = (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") return
    event.preventDefault()
    onOpen?.()
  }
  return (
    <div className="zkm-payment-bubble" data-side={side}>
      <div
        className="zkm-payment-bubble__body"
        role={onOpen ? "button" : undefined}
        tabIndex={onOpen ? 0 : undefined}
        aria-label={onOpen ? openLabel : undefined}
        onClick={onOpen}
        onKeyDown={onOpen ? open : undefined}
      >
        <span className="zkm-payment-bubble__label">{label}</span>
        <span className="zkm-payment-bubble__amount" data-struck={struck || undefined}>
          {amount}
        </span>
        {note && <span className="zkm-payment-bubble__note">{note}</span>}
      </div>
      {actions && actions.length > 0 && (
        <span className="zkm-payment-bubble__actions">
          {actions.map((action) => (
            <button
              key={action.label}
              type="button"
              className={
                action.primary
                  ? "zkm-btn-reset zkm-pressable zkm-hover zkm-payment-bubble__action zkm-gradient-button"
                  : "zkm-btn-reset zkm-pressable zkm-hover zkm-payment-bubble__action"
              }
              data-primary={action.primary || undefined}
              disabled={action.disabled || action.loading}
              aria-busy={action.loading || undefined}
              aria-label={action.loading ? action.label : undefined}
              onClick={action.onClick}
            >
              {action.loading ? <Spinner size={12} color="currentColor" /> : action.label}
            </button>
          ))}
        </span>
      )}
      <span
        className="zkm-payment-bubble__meta"
        data-tone={metaTone === "error" ? "error" : undefined}
      >
        {meta}
      </span>
    </div>
  )
}
