import { useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent, type ReactNode, type SyntheticEvent } from "react"
import { GradientText, TopNavIconButton } from "@obsidion/web-ds"

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** Native modal dialogs make the background inert and keep nested sheets in focus order. */
function useDialogFocus() {
  const ref = useRef<HTMLDivElement>(null)
  const overlay = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const opener = document.activeElement
    const dialog = overlay.current
    dialog?.showModal()
    ref.current?.focus()
    return () => {
      dialog?.close()
      // A destination may already own focus when this sheet unmounts.
      if (
        opener instanceof HTMLElement && opener.isConnected &&
        (document.activeElement === document.body || dialog?.contains(document.activeElement))
      ) opener.focus({ preventScroll: true })
    }
  }, [])
  return { ref, overlay }
}

/**
 * Shared flow sheet. Callers omit onClose while an operation must finish through its own controls.
 * Create and bare variants keep caller-owned content and existing specialized scroll containers.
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
  const { ref, overlay } = useDialogFocus()

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault()
      e.stopPropagation()
      onClose?.()
      return
    }
    if (e.key !== "Tab" || !ref.current) return
    const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (item) => !item.closest('[hidden], [inert]'),
    )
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

  return (
    <dialog
      ref={overlay}
      role="dialog"
      aria-modal="true"
      aria-label={label ?? title}
      className="ww-modal-overlay"
      onClick={onClose}
      onCancel={(e: SyntheticEvent) => {
        e.preventDefault()
        e.stopPropagation()
        onClose?.()
      }}
    >
      <div
        ref={ref}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onClick={(e: MouseEvent) => e.stopPropagation()}
        className={["ww-modal", variant === "create" && "ww-modal--create", className].filter(Boolean).join(" ")}
      >
        {variant === "create" && onClose && (
          <div className="ww-modal__close">
            <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
          </div>
        )}
        {!variant && (title || onBack || onClose) && (
          <div className="ww-modal__head">
            <span className="ww-modal__head-slot">
              {onBack && <TopNavIconButton icon="chevron-left" ariaLabel="Back" onClick={onBack} />}
            </span>
            <span className="ww-modal__head-title">
              {title && <GradientText size={24} weight={700}>{title}</GradientText>}
            </span>
            <span className="ww-modal__head-slot">
              {onClose && <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />}
            </span>
          </div>
        )}
        {children}
      </div>
    </dialog>
  )
}
