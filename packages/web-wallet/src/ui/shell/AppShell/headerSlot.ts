import { createContext } from "react"

/**
 * Where a screen puts its own controls in the shell's top bar: `end` after the bar's actions, and
 * `lead` in place of the phone's logo while the drawn tag is a draft. Null until each mounts.
 */
export const HeaderSlot = createContext<{ lead: HTMLElement | null; end: HTMLElement | null }>({
  lead: null,
  end: null,
})
