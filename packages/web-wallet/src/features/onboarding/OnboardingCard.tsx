import type { ReactNode } from "react"
import { GradientSpinner, Icon, TopNavIconButton } from "@obsidion/web-ds"

/**
 * The card of one signup step. The screen that owns the step sequence renders the
 * `.ww-modal-overlay` around it. The optional banner is the card's full-bleed header.
 */
export function OnboardingCard({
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
    <div
      role="dialog"
      aria-modal="true"
      className={["ww-modal", narrow && "ww-modal--narrow", className].filter(Boolean).join(" ")}
    >
      {banner && (
        <div className="ww-invite-banner" role="status">
          <Icon name="shield-check" size={24} color="var(--accent-green)" />
          <span>{banner}</span>
        </div>
      )}
      {onClose && (
        <div className="ww-modal__close">
          <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
        </div>
      )}
      {children}
    </div>
  )
}

/** Spinner body shared by the loading states: spinner, label, and a cancel when the op allows one. */
export function OnboardingSpinnerBody({
  label,
  onCancel,
  cancelLabel = "Cancel sign-in",
}: {
  label: string
  onCancel?: () => void
  cancelLabel?: string
}) {
  return (
    <div className="ww-invite-spinner">
      <GradientSpinner />
      <span className="ww-invite-spinner__label">{label}</span>
      {onCancel && (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-invite-pill"
          onClick={onCancel}
        >
          {cancelLabel}
        </button>
      )}
    </div>
  )
}
