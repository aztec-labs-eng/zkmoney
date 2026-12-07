import { createContext } from "react"
import type { Animated } from "react-native"

/** How far a sheet's content has scrolled, which its head reads to keep back and close in view. */
export const SheetScroll = createContext<Animated.Value | undefined>(undefined)
