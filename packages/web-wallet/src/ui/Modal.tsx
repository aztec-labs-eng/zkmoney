import { useEffect, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from "react"
import { GradientText, TopNavIconButton } from "@obsidion/web-ds"

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** Focus moves into the sheet on open and back to the opener on close. */
function useDialogFocus() {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const opener = document.activeElement
    ref.current?.focus()
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [])
  return ref
}

/**
 * Overlay + sheet shared by the flow modals: centered gradient title between two fixed control
 * slots (optional back chevron left, close X right), overlay click closes. States that must
 * resolve through their own buttons omit `onClose` and render no X.
 *
 * `variant="create"` swaps the header for the create-sheet chrome (`.ww-modal--create`): an
 * absolute close X and caller-owned content — used by the flow steps whose header is an icon
 * badge over a centered title. `label` names the dialog for assistive tech when that header
 * isn't a `title`.
 *
 * `variant="bare"` renders no chrome at all — dialog semantics only, for sheets that own their
 * whole surface (e.g. a `PayModalChrome` header with its own close X).
 *
 * Keyboard: Tab cycles inside the sheet, Escape closes when `onClose` exists.
 */
export function Modal({
  title,
  label,
  onBack,
  onClose,
  className,
  variant,
  children,
}: {
  title?: string
  label?: string
  onBack?: () => void
  onClose?: () => void
  className?: string
  variant?: "create" | "bare"
  children: ReactNode
}) {
  const ref = useDialogFocus()

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape" && onClose) {
      e.stopPropagation()
      onClose()
      return
    }
    if (e.key !== "Tab" || !ref.current) return
    const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)]
    if (items.length === 0) {
      e.preventDefault()
      return
    }
    const first = items[0]
    const last = items[items.length - 1]
    const active = document.activeElement
    if (e.shiftKey && (active === first || active === ref.current)) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && active === last) {
      e.preventDefault()
      first.focus()
    }
  }

  const dialogProps = {
    ref,
    "role": "dialog" as const,
    "aria-modal": true as const,
    "aria-label": label ?? title,
    "tabIndex": -1,
    onKeyDown,
    "onClick": (e: MouseEvent) => e.stopPropagation(),
  }

  if (variant === "bare") {
    return (
      <div className="ww-modal-overlay" onClick={onClose}>
        <div {...dialogProps} className={["ww-modal", className].filter(Boolean).join(" ")}>
          {children}
        </div>
      </div>
    )
  }
  if (variant === "create") {
    return (
      <div className="ww-modal-overlay" onClick={onClose}>
        <div
          {...dialogProps}
          className={["ww-modal", "ww-modal--create", className].filter(Boolean).join(" ")}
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
      <div {...dialogProps} className={["ww-modal", className].filter(Boolean).join(" ")}>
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
