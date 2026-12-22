import { useId, useRef, useState, type ReactNode } from "react"
import { useDomEffect } from "./useDomEffect"
import "./tipRow.css"

export function TipRow({
  mark,
  label,
  testId,
  className,
  children,
}: {
  mark: ReactNode
  label: string
  testId?: string
  className?: string
  children: ReactNode
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const row = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  useDomEffect(() => {
    if (!open) return
    const closeOutside = (event: Event) => {
      if (!row.current?.contains(event.target as Node)) setOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      button.current?.focus()
    }
    document.addEventListener("pointerdown", closeOutside)
    document.addEventListener("keydown", closeOnEscape, true)
    return () => {
      document.removeEventListener("pointerdown", closeOutside)
      document.removeEventListener("keydown", closeOnEscape, true)
    }
  }, [open])
  return (
    <div
      ref={row}
      className={className ? `ww-tiprow ${className}` : "ww-tiprow"}
      data-testid={testId}
      data-open={open || undefined}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
          setOpen(false)
        }
      }}
    >
      <button
        ref={button}
        type="button"
        className="zkm-btn-reset ww-tiprow__label"
        aria-describedby={id}
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      >
        {mark}
        {label}
      </button>
      <div className="ww-tiprow__tip" role="tooltip" id={id}>
        {children}
      </div>
    </div>
  )
}
