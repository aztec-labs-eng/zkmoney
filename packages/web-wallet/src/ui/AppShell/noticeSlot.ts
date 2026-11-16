import { createContext } from "react"

/** Sets where the shell hosts the keep-open notice: its top bar's banner room, or none. */
export const NoticeSlot = createContext<(host: HTMLElement | null) => void>(() => {})
