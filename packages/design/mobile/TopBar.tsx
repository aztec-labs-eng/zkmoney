import { ScrollEdgeEffect } from "@obsidion/scroll-edge-effect"
import { useMemo, type ReactNode, type RefObject } from "react"
import { Animated, StyleSheet, View, type ScrollViewInstance } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { Backdrop } from "./Backdrop"
import { liquidGlass } from "./Glass"
import { layer, layout, size, space } from "./tokens"
import { themedStyles } from "./theme"
import { usePageSides } from "./usePageSides"

/** How far a page scrolls before its content, `layout.pageInset` below the safe area, reaches the bar's lower edge. */
const UNDER = layout.pageInset - layout.topBarInset - size.iconButton - space[16]

/**
 * The phone shell's top bar, floating over the page: the menu's button and the search. It casts no
 * shadow. Its row stands at the page's sides, so it lines up with the page's column and stays clear of
 * a side rail.
 *
 * From iOS 26, the page's content blurs and fades as it scrolls under the bar, in UIKit's scroll edge
 * effect for `scrollView` in its soft style, with no fill and no line, so the bar's glass shows what
 * lies under it and the bar reads as the page. Elsewhere the bar fills in as
 * the page scrolls under it, with the page's color and grain and a hairline along its lower edge.
 * `scroll` is the page's scroll offset, which a native-driver `Animated.event` sets, so the fill
 * follows the page on the UI thread and a fling can't outrun it.
 */
export function TopBar({
  scroll,
  scrollView,
  children,
}: {
  scroll: Animated.Value
  scrollView: RefObject<ScrollViewInstance | null>
  children: ReactNode
}) {
  const styles = useStyles()
  const insets = useSafeAreaInsets()
  const sides = usePageSides()
  const fill = useMemo(
    () => scroll.interpolate({ inputRange: [0, UNDER], outputRange: [0, 1], extrapolate: "clamp" }),
    [scroll],
  )
  const top = insets.top + layout.topBarInset
  const height = top + size.iconButton + space[16]
  return (
    <>
      {liquidGlass ? (
        <ScrollEdgeEffect scrollView={scrollView} soft style={[styles.edgeEffect, { height }]} />
      ) : (
        <>
          {/* Always filled, for a fixed page, which scrolls itself without moving `scroll`. At rest it matches the page. */}
          <View pointerEvents="none" style={[styles.fill, { height: top }]}>
            <Backdrop />
          </View>
          <Animated.View pointerEvents="none" style={[styles.fill, { height, opacity: fill }]}>
            <Backdrop />
            <View style={styles.edge} />
          </Animated.View>
        </>
      )}
      <View style={[styles.bar, { paddingTop: top, left: sides.left, right: sides.right }]}>
        {children}
      </View>
    </>
  )
}

const useStyles = themedStyles(({ color }) => ({
  edgeEffect: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: layer.topBar,
  },
  fill: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: layer.topBar,
    overflow: "hidden",
    backgroundColor: color.topBarFill,
  },
  edge: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: color.divider,
  },
  bar: {
    position: "absolute",
    top: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: space[16],
    zIndex: layer.topBar,
  },
}))
