import { Image, StyleSheet, useWindowDimensions, View } from "react-native"
import type { Theme } from "../core/src/tokens"
import { useTheme } from "./theme"

/** Film's grain tile, 128 points square, in each theme. Each has a file for each of the phones' scales. */
const GRAIN: Readonly<Record<Theme, number>> = {
  dark: require("./assets/backgrounds/film-dark.png"),
  light: require("./assets/backgrounds/film-light.png"),
}

/**
 * The page's grain, Film, tiled from its container's top left across a screen's size. Its
 * container starts at the screen's top left, so the grain stays still as a page scrolls over it
 * and lines up under the top bar's fill.
 */
export function Backdrop() {
  const theme = useTheme()
  const { width, height } = useWindowDimensions()
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.backdrop, { width, height }]}
    >
      <Image source={GRAIN[theme]} resizeMode="repeat" fadeDuration={0} style={{ width, height }} />
    </View>
  )
}

const styles = StyleSheet.create({
  backdrop: { position: "absolute", top: 0, left: 0 },
})
