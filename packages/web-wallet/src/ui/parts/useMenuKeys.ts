import { useState, type KeyboardEvent, type RefObject } from "react"
import { useDomEffect } from "./useDomEffect"

/** The menu's options: its enabled buttons, leaving out a button inside another. */
const optionsIn = (menu: HTMLElement | null | undefined): HTMLButtonElement[] =>
  [...(menu?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])].filter(
    (button) => !button.parentElement?.closest("button"),
  )

/**
 * The keys of an input that opens a menu under it. Up and Down move a highlight through the menu's
 * options, and Enter picks the highlighted one or, with none, calls `onEnter`. Escape calls
 * `onClear` while the input holds text and is left to the page otherwise, so a sheet still closes.
 * Any other key drops the highlight, since typing changes the options.
 */
export function useMenuKeys(
  menu: RefObject<HTMLElement | null>,
  { value, onEnter, onClear }: { value: string; onEnter?: () => void; onClear: () => void },
) {
  const [active, setActive] = useState(-1)

  useDomEffect(() => {
    const options = optionsIn(menu.current)
    options.forEach((option, i) => option.toggleAttribute("data-menu-active", i === active))
    options[active]?.scrollIntoView?.({ block: "nearest" })
  })

  return (event: KeyboardEvent<HTMLInputElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
    if (step) {
      const count = optionsIn(menu.current).length
      if (!count) return
      event.preventDefault()
      setActive((now) => (now < 0 && step < 0 ? count - 1 : (now + step + count) % count))
      return
    }
    if (event.key === "Enter") {
      const option = optionsIn(menu.current)[active]
      event.preventDefault()
      setActive(-1)
      if (option) option.click()
      else onEnter?.()
      return
    }
    if (event.key === "Escape") {
      setActive(-1)
      if (!value) return
      event.preventDefault()
      event.stopPropagation()
      onClear()
      return
    }
    setActive(-1)
  }
}
