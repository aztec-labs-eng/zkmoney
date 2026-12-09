import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react"
import { Icon } from "./Icon"

export interface DropdownMenuItem {
  icon: string
  label: string
  onSelect: () => void
  /** "danger" draws the item in the destructive color, as "Delete contact". */
  tone?: "default" | "danger"
}

function MenuItems({
  items,
  onPick,
  menu,
}: {
  items: readonly DropdownMenuItem[]
  onPick: () => void
  menu: boolean
}) {
  return items.map((item) => (
    <button
      key={item.label}
      type="button"
      role={menu ? "menuitem" : undefined}
      tabIndex={menu ? -1 : undefined}
      className="zkm-btn-reset zkm-dropdown__item"
      data-tone={item.tone === "danger" ? "danger" : undefined}
      onClick={() => {
        onPick()
        item.onSelect()
      }}
    >
      <Icon name={item.icon} size={16} />
      <span className="zkm-dropdown__label">{item.label}</span>
    </button>
  ))
}

export interface DropdownMenuListProps {
  items: readonly DropdownMenuItem[]
  /** Runs before the picked item's `onSelect`, as closing the sheet that holds the list. */
  onPick: () => void
}

/** The menu's items as a plain list, for a bottom sheet that offers the same choices on a phone. */
export function DropdownMenuList({ items, onPick }: DropdownMenuListProps) {
  return (
    <div className="zkm-dropdown__list">
      <MenuItems items={items} onPick={onPick} menu={false} />
    </div>
  )
}

export interface DropdownMenuProps {
  /** The control that opens the menu, such as an `AccountPill` with `menu` set. */
  children: ReactNode
  open: boolean
  /** Escape, a press outside, or picking an item closes the menu. */
  onClose: () => void
  items: readonly DropdownMenuItem[]
  id: string
  ariaLabel: string
  /** The trigger's edge the menu lines up with: "end" under the desktop pill, "start" under the phone's account button. */
  align?: "start" | "end"
}

/** A menu that drops below its trigger, aligned to one of its edges, as the account menu. */
export function DropdownMenu({
  children,
  open,
  onClose,
  items,
  id,
  ariaLabel,
  align = "end",
}: DropdownMenuProps) {
  const root = useRef<HTMLSpanElement>(null)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus()
  }, [open])

  useEffect(() => {
    if (!open) return
    const press = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) onClose()
    }
    document.addEventListener("pointerdown", press)
    return () => document.removeEventListener("pointerdown", press)
  }, [open, onClose])

  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const entries = [...(list.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])]
    const at = entries.indexOf(document.activeElement as HTMLElement)
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
    if (step) {
      event.preventDefault()
      entries[(at + step + entries.length) % entries.length]?.focus()
    } else if (event.key === "Escape") {
      event.preventDefault()
      onClose()
      root.current?.querySelector<HTMLElement>("button")?.focus()
    } else if (event.key === "Tab") {
      onClose()
    }
  }

  return (
    <span ref={root} className="zkm-dropdown">
      {children}
      {open && (
        <div
          ref={list}
          id={id}
          role="menu"
          aria-label={ariaLabel}
          className={
            align === "start"
              ? "zkm-menu-surface zkm-dropdown__menu zkm-dropdown__menu--start"
              : "zkm-menu-surface zkm-dropdown__menu"
          }
          onKeyDown={keyDown}
        >
          <MenuItems items={items} onPick={onClose} menu />
        </div>
      )}
    </span>
  )
}
