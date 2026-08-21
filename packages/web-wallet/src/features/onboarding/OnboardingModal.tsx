import type { ReactNode } from "react"
import { Icon, Spinner, TopNavIconButton } from "@obsidion/web-ds"

/**
 * Signup step modal over the invitation page. The optional banner (the
 * educational line shown while a spinner runs) floats above the modal, part of
 * the loading state rather than a separate screen.
 */
export function OnboardingModal({
  onClose,
  banner,
  narrow = false,
  className,
  children,
}: {
  /** Renders the close X; omit for states that must resolve via their own buttons. */
  onClose?: () => void
  banner?: string
  /** Compact spinner/success card instead of the full step card. */
  narrow?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <div className="ww-modal-overlay">
      {banner && (
        <div className="ww-invite-banner" role="status">
          <Icon name="lock-shield" size={16} color="var(--accent-green)" />
          <span>{banner}</span>
        </div>
      )}
      <div
        role="dialog"
        aria-modal="true"
        className={["ww-modal", narrow && "ww-modal--narrow", className].filter(Boolean).join(" ")}
      >
        {onClose && (
          <div className="ww-modal__close">
            <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
          </div>
        )}
        {children}
      </div>
    </div>
  )
}

/** Spinner body shared by the two loading states: spinner, label, cancel. */
export function OnboardingSpinnerBody({
  label,
  onCancel,
  cancelLabel = "Cancel sign-in",
}: {
  label: string
  onCancel: () => void
  cancelLabel?: string
}) {
  return (
    <div className="ww-invite-spinner">
      <Spinner size={28} color="#4da3ff" />
      <span className="zkm-type-body" style={{ color: "var(--text-primary)", textAlign: "center" }}>
        {label}
      </span>
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-invite-cancel"
        onClick={onCancel}
      >
        {cancelLabel}
      </button>
    </div>
  )
}
