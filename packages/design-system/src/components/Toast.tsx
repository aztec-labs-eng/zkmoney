import { Icon } from "./Icon"
import { Spinner } from "./Effects"

export type ToastKind = "success" | "error" | "progress"

const KIND_ICON: Record<Exclude<ToastKind, "progress">, { name: string; color: string }> = {
  success: { name: "check-circle", color: "var(--accent-green)" },
  error: { name: "alert-circle", color: "var(--accent-pink)" },
}

export interface ToastProps {
  kind: ToastKind
  message: string
  actionLabel?: string
  onAction?: () => void
  onDismiss?: () => void
  className?: string
}

export function Toast({ kind, message, actionLabel, onAction, onDismiss, className }: ToastProps) {
  return (
    <div className={["zkm-toast", className].filter(Boolean).join(" ")}>
      {kind === "progress" ? (
        <Spinner size={16} color="var(--accent-indigo)" />
      ) : (
        <Icon name={KIND_ICON[kind].name} size={18} color={KIND_ICON[kind].color} />
      )}
      <span className="zkm-toast__message">{message}</span>
      {actionLabel && (
        <button type="button" className="zkm-btn-reset zkm-toast__action" onClick={onAction}>
          {actionLabel}
        </button>
      )}
      {onDismiss && (
        <button
          type="button"
          className="zkm-btn-reset zkm-toast__dismiss"
          onClick={onDismiss}
          aria-label="Dismiss"
        >
          <Icon name="x" size={14} strokeWidth={2.5} />
        </button>
      )}
    </div>
  )
}
