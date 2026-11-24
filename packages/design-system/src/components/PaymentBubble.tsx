import type { KeyboardEvent } from "react"
import { Spinner } from "./Effects"

export interface PaymentBubbleAction {
  label: string
  onClick: () => void
  /** The brand gradient, as "Pay $50.25"; the others are neutral. */
  primary?: boolean
  disabled?: boolean
  /** Shows a spinner in place of the label, which stays the accessible name. */
  loading?: boolean
}

export interface PaymentBubbleProps {
  /** "out" sits on the right in the outgoing tint; "in" sits on the left. */
  side: "out" | "in"
  /** The line over the amount, as "You sent" or "@alex requested". */
  label: string
  amount: string
  /** The payment's note. */
  note?: string
  /** The small print under it, as "18:42", "Sending…" or "11:20 · Unpaid". */
  meta: string
  /** "error" colors the small print, as a failed payment. */
  metaTone?: "default" | "error"
  /** Strikes the amount through, as a payment that failed or a request declined. */
  struck?: boolean
  actions?: readonly PaymentBubbleAction[]
  /** Opens the payment's details; the actions stay their own buttons. */
  onOpen?: () => void
  /** The accessible name of the open control. */
  openLabel?: string
}

/** One payment in a thread with a contact: what happened, the amount, the note and when. */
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
        className={onOpen ? "zkm-hover zkm-payment-bubble__body" : "zkm-payment-bubble__body"}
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
