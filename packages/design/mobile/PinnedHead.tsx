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
 * and the page's content scrolls under it in UIKit's scroll edge effect, in its automatic style. The
 * iOS 27 SDK draws that as a band with a line along its lower edge, as under a navigation bar. The
 * page's first line then starts `layout.pinnedHeadInset` below the safe area, and lower by however
 * much a large text size makes the head taller than its button: `onInset` reports that space, and
 * the edge effect grows with the head. Elsewhere, Android and iOS before 26, the head stays at
 * the top of the page and scrolls away with it. A page with no ScreenHeader inside shows nothing
 * more.
 */
export function PinnedHead({
  scrollView,
  onInset,
  children,
}: {
  scrollView: RefObject<ScrollViewInstance | null>
  onInset?(inset: number): void
  children: ReactNode
}) {
  const styles = useStyles()
  const insets = useSafeAreaInsets()
  const sides = usePageSides()
  const [head, setHead] = useState<ReactNode>()
  const [grown, setGrown] = useState(0)
  if (!liquidGlass) return children
  const top = insets.top + layout.topBarInset
  return (
    <>
      <Pin.Provider value={setHead}>{children}</Pin.Provider>
      {head && (
        <>
          <ScrollEdgeEffect
            scrollView={scrollView}
            style={[styles.edgeEffect, { height: top + size.glassCircle + grown + space[16] }]}
          />
          <View
            onLayout={({ nativeEvent }) => {
              const by = Math.max(0, nativeEvent.layout.height - top - size.glassCircle)
              setGrown(by)
              onInset?.(layout.pinnedHeadInset + by)
            }}
            style={[styles.head, { paddingTop: top, left: sides.left, right: sides.right }]}
          >
            {head}
          </View>
        </>
      )}
    </>
  )
}

/**
 * The space a page leaves above its first line for its head: from iOS 26, `layout.pinnedHeadInset`,
 * which grows with the head when the page passes the setter to `PinnedHead`'s `onInset`; elsewhere
 * `space[16]`, where the head stands in the page's flow.
 */
export function useHeadInset() {
  return useState<number>(liquidGlass ? layout.pinnedHeadInset : space[16])
}

const useStyles = themedStyles(() => ({
  edgeEffect: { position: "absolute", top: 0, left: 0, right: 0, zIndex: layer.topBar },
  head: { position: "absolute", top: 0, zIndex: layer.topBar },
}))
