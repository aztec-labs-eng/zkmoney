import type { ReactNode } from "react"
import { GradientText, TopNavIconButton } from "@obsidion/web-ds"

/**
 * Overlay + sheet shared by the flow modals: centered gradient title between two fixed control
 * slots (optional back chevron left, close X right), overlay click closes. States that must
 * resolve through their own buttons omit `onClose` and render no X.
 *
 * `variant="create"` swaps the header for the create-sheet chrome (`.ww-modal--create`): an
 * absolute close X and caller-owned content — used by the flow steps whose header is an icon
 * badge over a centered title.
 */
export function Modal({
  title,
  onBack,
  onClose,
  className,
  variant,
  children,
}: {
  title?: string
  onBack?: () => void
  onClose?: () => void
  className?: string
  variant?: "create"
  children: ReactNode
}) {
  if (variant === "create") {
    return (
      <div className="ww-modal-overlay" onClick={onClose}>
        <div
          role="dialog"
          aria-modal="true"
          className={["ww-modal", "ww-modal--create", className].filter(Boolean).join(" ")}
          onClick={(e) => e.stopPropagation()}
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
  return (
    <div className="ww-modal-overlay" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        className={["ww-modal", className].filter(Boolean).join(" ")}
        onClick={(e) => e.stopPropagation()}
      >
        {(title || onBack || onClose) && (
          <div className="ww-modal__head">
            <span className="ww-modal__head-slot">
              {onBack && <TopNavIconButton icon="chevron-left" ariaLabel="Back" onClick={onBack} />}
            </span>
            <span className="ww-modal__head-title">
              {title && (
                <GradientText size={24} weight={700}>
                  {title}
                </GradientText>
              )}
            </span>
            <span className="ww-modal__head-slot">
              {onClose && <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />}
            </span>
          </div>
        )}
        {children}
      </div>
    </div>
  )
}
