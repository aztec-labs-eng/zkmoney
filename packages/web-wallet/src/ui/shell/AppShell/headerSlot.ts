import { createContext } from "react"

export const HeaderSlot = createContext<{ lead: HTMLElement | null; end: HTMLElement | null }>({
  lead: null,
  end: null,
})
