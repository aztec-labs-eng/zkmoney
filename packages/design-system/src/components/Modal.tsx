import { useEffect } from "react"
import type { ReactNode } from "react"
import { TopNavIconButton } from "./NavBars"

export interface ModalProps {
  open: boolean
  onClose: () => void
  title?: string
  /** Card max-width in px. Default 520. */
  width?: number
  /** Hide the top-right close button (overlay click still closes). */
  hideClose?: boolean
  children: ReactNode
  className?: string
}

/**
 * Overlay dialog: blurred backdrop, centered sheet-surface card; presents as a
 * bottom sheet under 640px. Overlay click and Escape close it. No portal, so
 * mount it outside transformed ancestors.
 */
export function Modal({
  open,
  onClose,
  title,
  width = 520,
  hideClose = false,
  children,
  className,
}: ModalProps) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open, onClose])

  if (!open) return null
  return (
    <div className="zkm-modal-overlay" onClick={onClose}>
      <div
        className={["zkm-modal", className].filter(Boolean).join(" ")}
        style={{ width: `min(${width}px, calc(100vw - 32px))` }}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        {(title || !hideClose) && (
          <div className="zkm-modal__header">
            {title && <span className="zkm-modal__title">{title}</span>}
            {!hideClose && <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />}
          </div>
        )}
        {children}
      </div>
    </div>
  )
}
