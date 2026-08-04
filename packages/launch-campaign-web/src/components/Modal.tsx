import { useEffect, type ReactNode } from "react"
import { Icon } from "@obsidion/web-ds"

export interface ModalProps {
  /** Accessible name for the dialog. */
  title: string
  /** Omitted for blocking modals that must be dismissed through their own CTA. */
  onClose?: () => void
  /** Clicking the scrim dismisses, unless the modal is blocking. */
  dismissOnScrim?: boolean
  width?: number
  children: ReactNode
}

/**
 * Centered dialog over a dimmed page. App-local because the design system's sheets are
 * bottom-anchored mobile surfaces, and this campaign is desktop-first.
 */
export function Modal({ title, onClose, dismissOnScrim = true, width, children }: ModalProps) {
  useEffect(() => {
    if (!onClose) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [onClose])

  return (
    <div className="lc-modal">
      <div
        className="lc-modal__scrim"
        onClick={onClose && dismissOnScrim ? onClose : undefined}
        aria-hidden="true"
      />
      <div
        className="lc-modal__panel"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        style={width ? { maxWidth: width } : undefined}
      >
        {onClose && (
          <button type="button" className="lc-modal__close" onClick={onClose} aria-label="Close">
            <Icon name="x" size={12} />
          </button>
        )}
        {children}
      </div>
    </div>
  )
}

/** Back chevron for modals with an inner step, e.g. the wallet picker or the email form. */
export function ModalBack({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="lc-modal__back" onClick={onClick} aria-label="Back">
      <Icon name="chevron-left" size={12} />
    </button>
  )
}
