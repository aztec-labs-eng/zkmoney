import { createContext } from "react"
import type { Animated } from "react-native"
import { space } from "./tokens"

/** How far a sheet's content has scrolled, which its head reads to keep back and close in view. */
export const SheetScroll = createContext<Animated.Value | undefined>(undefined)

/**
 * Where a sheet's head stands: the room above it, which the strip behind back and close covers, and
 * how far back and close rise into that room once the sheet scrolls. A sheet over the page leaves a
 * little room, and they rise toward its top. A full sheet's room reaches up under the status bar, and
 * they stay where they stand.
 */
export const SheetTop = createContext({ room: space[24], lift: space[12] })
