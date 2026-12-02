import { createContext } from "react"
import type { Animated } from "react-native"

/**
 * How far a sheet's content has scrolled, which its head reads to keep back and close in view, and
 * how far they rise with the content toward the sheet's top before they stay put.
 */
export interface SheetScrollState {
  scrolled: Animated.Value
  lift: number
}

export const SheetScroll = createContext<SheetScrollState | undefined>(undefined)
