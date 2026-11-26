import { useEffect, useRef, type ReactNode } from "react"
import { Animated, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { Backdrop } from "./Backdrop"
import { layer, layout, size, space } from "./tokens"
import { themedStyles } from "./theme"
import { usePageSides } from "./usePageSides"

/**
 * The phone shell's top bar, floating over the page: the menu's button and the search. It fills in
 * once the page scrolls under it, with the page's color and grain. Its row stands at the page's
 * sides, so it lines up with the page's column and stays clear of a side rail.
 */
export function TopBar({ scrolled, children }: { scrolled: boolean; children: ReactNode }) {
  const styles = useStyles()
  const insets = useSafeAreaInsets()
  const sides = usePageSides()
  const fill = useRef(new Animated.Value(0)).current
  useEffect(() => {
    Animated.timing(fill, {
      toValue: scrolled ? 1 : 0,
      duration: 200,
      useNativeDriver: true,
    }).start()
  }, [fill, scrolled])
  const top = insets.top + layout.topBarInset
  return (
    <>
      <Animated.View
        pointerEvents="none"
        style={[styles.fill, { height: top + size.iconButton + space[16], opacity: fill }]}
      >
        <Backdrop />
      </Animated.View>
      <View style={[styles.bar, { paddingTop: top, left: sides.left, right: sides.right }]}>
        {children}
      </View>
    </>
  )
}

const useStyles = themedStyles(({ color }) => ({
  fill: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: layer.topBar,
    overflow: "hidden",
    backgroundColor: color.topBarFill,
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
