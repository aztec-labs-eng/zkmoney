import { createContext } from "react"

export const NoticeSlot = createContext<(host: HTMLElement | null) => void>(() => {})
