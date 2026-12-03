import { createContext } from "react"

/** Where a screen adds its own controls at the end of the shell's top bar: null until it mounts. */
export const HeaderSlot = createContext<HTMLElement | null>(null)
