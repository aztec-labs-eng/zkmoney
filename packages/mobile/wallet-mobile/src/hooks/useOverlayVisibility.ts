import { useCallback, useState } from "react"
import { useFocusEffect } from "expo-router"
import { useBottomSheet } from "../contexts/BottomSheetContext"

/**
 * `[visible, setVisible]` for a tab-bar-coupled overlay. Calling `setVisible`
 * also drives `useBottomSheet().setTabBarHidden`, so the bottom tab bar hides
 * whenever the overlay is open. Generalises the four `setXxxVisibleRaw +
 * setTabBarHidden` wrappers previously inlined in `app/(tabs)/payments.tsx`.
 *
 * Use only for overlays that should hide the tab bar. Plain modals (e.g. the
 * add-contact sheet) should use `useState` directly.
 */
export function useOverlayVisibility(
  initial: boolean = false,
): [boolean, (visible: boolean) => void] {
  const { setTabBarHidden } = useBottomSheet()
  const [visible, setVisibleRaw] = useState(initial)

  const setVisible = useCallback(
    (next: boolean) => {
      setVisibleRaw(next)
      setTabBarHidden(next)
    },
    [setTabBarHidden],
  )

  return [visible, setVisible]
}

/**
 * Restores the tab bar when the user navigates away from this screen while
 * any tab-bar-coupled overlay is still open. Pass a single derived boolean
 * (e.g. `a || b || c`) so the underlying `useFocusEffect` dependency is a
 * stable primitive — passing a boolean array would re-bind the effect on
 * every render.
 */
export function useTabBarFocusReset(anyOverlayVisible: boolean): void {
  const { setTabBarHidden } = useBottomSheet()
  useFocusEffect(
    useCallback(() => {
      return () => {
        if (anyOverlayVisible) {
          setTabBarHidden(false)
        }
      }
    }, [anyOverlayVisible, setTabBarHidden]),
  )
}
