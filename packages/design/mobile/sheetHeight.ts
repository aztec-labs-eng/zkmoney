import { useEffect, useState } from "react"
import { Keyboard, Platform, useWindowDimensions } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { space } from "./tokens"

/**
 * The most a sheet's content may take: the screen below its top inset and above the keyboard, or
 * above the bottom inset while no keyboard shows, less a gap where the page shows above a sheet over
 * it. A full sheet takes all of it. Taller content scrolls within the sheet. Android measures the
 * keyboard from the top of the navigation bar, under which the app draws.
 */
export function useSheetContentHeight(full = false) {
  const { height } = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const keyboard = useKeyboardHeight()
  const below = keyboard
    ? keyboard + (Platform.OS === "android" ? insets.bottom : 0)
    : insets.bottom
  return height - insets.top - below - (full ? 0 : space[40])
}

/** How much of the screen the keyboard covers, as soon as each platform says. */
function useKeyboardHeight() {
  const [height, setHeight] = useState(0)
  useEffect(() => {
    const ios = Platform.OS === "ios"
    const shown = Keyboard.addListener(ios ? "keyboardWillShow" : "keyboardDidShow", (e) =>
      setHeight(e.endCoordinates.height),
    )
    const hidden = Keyboard.addListener(ios ? "keyboardWillHide" : "keyboardDidHide", () =>
      setHeight(0),
    )
    return () => {
      shown.remove()
      hidden.remove()
    }
  }, [])
  return height
}
