import { ScrollEdgeEffect } from "@obsidion/scroll-edge-effect"
import { createContext, useState, type ReactNode, type RefObject } from "react"
import { View, type ScrollViewInstance } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { liquidGlass } from "./Glass"
import { layer, layout, size, space } from "./tokens"
import { themedStyles } from "./theme"
import { usePageSides } from "./usePageSides"

/** Takes the head of a page whose head is pinned: the ScreenHeader hands its row here. */
export const Pin = createContext<((head: ReactNode) => void) | undefined>(undefined)

/**
 * Pins the head of the page inside it over the page's scroll view, from iOS 26, as a navigation bar
 * is: the ScreenHeader in `children` stands over `scrollView`'s top edge with a glass back button,
 * and the page's content blurs and fades as it scrolls under it, in UIKit's scroll edge effect. The
 * page's first line then starts `layout.pinnedHeadInset` below the safe area. Elsewhere, Android and
 * iOS before 26, the head stays at the top of the page and scrolls away with it. A page with no
 * ScreenHeader inside shows nothing more.
 */
export function PinnedHead({
  scrollView,
  children,
}: {
  scrollView: RefObject<ScrollViewInstance | null>
  children: ReactNode
}) {
  const styles = useStyles()
  const insets = useSafeAreaInsets()
  const sides = usePageSides()
  const [head, setHead] = useState<ReactNode>()
  if (!liquidGlass) return children
  const top = insets.top + layout.topBarInset
  return (
    <>
      <Pin.Provider value={setHead}>{children}</Pin.Provider>
      {head && (
        <>
          <ScrollEdgeEffect
            scrollView={scrollView}
            style={[styles.edgeEffect, { height: top + size.glassCircle + space[16] }]}
          />
          <View style={[styles.head, { paddingTop: top, left: sides.left, right: sides.right }]}>
            {head}
          </View>
        </>
      )}
    </>
  )
}

const useStyles = themedStyles(() => ({
  edgeEffect: { position: "absolute", top: 0, left: 0, right: 0, zIndex: layer.topBar },
  head: { position: "absolute", top: 0, zIndex: layer.topBar },
}))
