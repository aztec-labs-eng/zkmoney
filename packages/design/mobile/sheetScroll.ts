import { createContext, useCallback, useContext, type RefObject } from "react"
import type { Animated, ScrollViewInstance } from "react-native"

/** How far a sheet's content has scrolled, which its head reads to keep back and close in view. */
export const SheetScroll = createContext<Animated.Value | undefined>(undefined)

/** Scrolls a sheet to its end, as `useSheetEnd` says. */
export const SheetEnd = createContext<(() => void) | undefined>(undefined)

/**
 * Gives a function that scrolls the sheet around the caller to its end, so what the caller just
 * opened shows above the keyboard, such as the list under a picker's Change. Pass it as that
 * content's `onLayout`. Outside a sheet it does nothing.
 */
export const useSheetEnd = () => useContext(SheetEnd) ?? NOTHING

const NOTHING = () => {}

/**
 * The sheet's side of `useSheetEnd`. It scrolls a frame later, as Android runs a scroll before the
 * layout that asked for it reaches the screen.
 */
export function useScrollToEnd(scroll: RefObject<ScrollViewInstance | null>) {
  return useCallback(() => {
    requestAnimationFrame(() => scroll.current?.scrollToEnd())
  }, [scroll])
}
