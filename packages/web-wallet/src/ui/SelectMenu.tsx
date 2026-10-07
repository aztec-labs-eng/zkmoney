import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react"
import { Icon } from "@obsidion/web-ds"

export type SelectMenuOption = { value: string; label: string }

export function SelectMenu({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string
  options: readonly SelectMenuOption[]
  onChange?: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  const labelId = useId()
  const valueId = useId()
  const listId = useId()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const selected = options.find((option) => option.value === value)

  useEffect(() => {
    if (!open) return
    const items = [...(list.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])]
    items[
      Math.max(
        0,
        items.findIndex((option) => option.getAttribute("aria-selected") === "true"),
      )
    ]?.focus({ preventScroll: true })
    const scroll = root.current?.closest<HTMLElement>(".ww-page-modal__scroll")
    const menu = list.current
    if (scroll && menu) {
      const bottom = menu.getBoundingClientRect().bottom - scroll.getBoundingClientRect().bottom
      if (bottom > 0) scroll.scrollTop += bottom
    }
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener("pointerdown", dismiss, true)
    return () => document.removeEventListener("pointerdown", dismiss, true)
  }, [open])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && open) {
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      trigger.current?.focus()
      return
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return
    event.preventDefault()
    if (!open) {
      setOpen(true)
      return
    }
    const items = [...(list.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])]
    if (!items.length) return
    const current = Math.max(
      0,
      items.findIndex((item) => item === document.activeElement),
    )
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
        ? items.length - 1
        : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length
    items[next]?.focus()
  }

  return (
    <div
      ref={root}
      className="ww-select-menu"
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false)
      }}
    >
      <span id={labelId} className="ww-select-menu__label">
        {label}
      </span>
      <button
        ref={trigger}
        type="button"
        className="zkm-btn-reset ww-select-menu__trigger"
        aria-labelledby={`${labelId} ${valueId}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen((current) => !current)}
      >
        <span id={valueId}>{selected?.label ?? value}</span>
        <Icon name="chevron-down" size={20} />
      </button>
      {open && (
        <div
          ref={list}
          id={listId}
          role="listbox"
          aria-labelledby={labelId}
          className="ww-select-menu__list"
        >
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="option"
              aria-selected={option.value === value}
              className="zkm-btn-reset ww-select-menu__option"
              onClick={() => {
                onChange?.(option.value)
                setOpen(false)
                trigger.current?.focus()
              }}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
