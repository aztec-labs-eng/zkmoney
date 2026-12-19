import { useEffect, useLayoutEffect, useRef, type FocusEvent, type ReactNode } from "react"

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export interface PopoverProps {
  /** The control that opens the panel, such as a `PillButton` with `ariaExpanded` and `ariaControls`. */
  children: ReactNode
  open: boolean
  /** Escape, a press outside, or Tab past the panel's last control closes it. */
  onClose: () => void
  content: ReactNode
  id: string
  ariaLabel?: string
  /** The id of a heading inside `content`, such as `FilterPanel`'s `titleId`. */
  ariaLabelledBy?: string
}

/** A non-modal panel that drops below its trigger, aligned to its end edge, as the Activity filters. */
export function Popover({
  children,
  open,
  onClose,
  content,
  id,
  ariaLabel,
  ariaLabelledBy,
}: PopoverProps) {
  const root = useRef<HTMLSpanElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose

  useLayoutEffect(() => {
    if (!open) return
    const fit = () =>
      panel.current?.style.setProperty(
        "--zkm-popover-top",
        `${Math.max(0, panel.current.getBoundingClientRect().top)}px`,
      )
    fit()
    panel.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus()
    window.addEventListener("resize", fit)
    return () => window.removeEventListener("resize", fit)
  }, [open])

  useEffect(() => {
    if (!open) return
    const press = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) close.current()
    }
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      close.current()
      root.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus()
    }
    document.addEventListener("pointerdown", press)
    document.addEventListener("keydown", key)
    return () => {
      document.removeEventListener("pointerdown", press)
      document.removeEventListener("keydown", key)
    }
  }, [open])

  const blur = (event: FocusEvent) => {
    const next = event.relatedTarget as Node | null
    if (next && !root.current?.contains(next)) close.current()
  }

  return (
    <span ref={root} className="zkm-popover" onBlur={open ? blur : undefined}>
      {children}
      {open && (
        <div
          ref={panel}
          id={id}
          role="dialog"
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          className="zkm-popover__panel"
        >
          {content}
        </div>
      )}
    </span>
  )
}
