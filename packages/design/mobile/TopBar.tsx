import { useEffect, useRef, type ReactNode } from "react"
import { Animated, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { Backdrop } from "./Backdrop"
import { layer, layout, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"
import { usePageSides } from "./usePageSides"

/**
 * The phone shell's top bar, floating over the page: the menu's button and the search. It fills in
 * once the page scrolls under it, with the page's color and grain, and the page fades out under its
 * edge. Its row stands at the page's
 * sides, so it lines up with the page's column and stays clear of a side rail.
 */
export function TopBar({ scrolled, children }: { scrolled: boolean; children: ReactNode }) {
  const styles = useStyles()
  const insets = useSafeAreaInsets()
  const sides = usePageSides()
  const { color } = usePalette()
  const fill = useRef(new Animated.Value(0)).current
  useEffect(() => {
    Animated.timing(fill, {
      toValue: scrolled ? 1 : 0,
      duration: 200,
      useNativeDriver: true,
    }).start()
  }, [fill, scrolled])
  const top = insets.top + layout.topBarInset
  const height = top + size.iconButton + space[16]
  return (
    <>
      {/* Always filled: a fast scroll outruns the fade-in. At rest it matches the page. */}
      <View pointerEvents="none" style={[styles.fill, { height: top }]}>
        <Backdrop />
      </View>
      <Animated.View pointerEvents="none" style={[styles.fill, { height, opacity: fill }]}>
        <Backdrop />
      </Animated.View>
      <Animated.View
        pointerEvents="none"
        style={[
          styles.fade,
          {
            top: height,
            opacity: fill,
            backgroundImage: `linear-gradient(to bottom, ${color.topBarFill}, ${color.topBarFill}00)`,
          },
        ]}
      />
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
  fade: {
    position: "absolute",
    left: 0,
    right: 0,
    height: space[24],
    zIndex: layer.topBar,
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
