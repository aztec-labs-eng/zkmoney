import { Image, StyleSheet, useWindowDimensions, View } from "react-native"
import type { Theme } from "../core/src/tokens"
import { useBackground, useTheme } from "./theme"
import type { Background } from "./tokens"

/** Each grain's tile, 128 points square, in each theme. Each has a file for each of the phones' scales. */
const GRAINS: Readonly<Record<Exclude<Background, "flat">, Readonly<Record<Theme, number>>>> = {
  film: {
    dark: require("./assets/backgrounds/film-dark.png"),
    light: require("./assets/backgrounds/film-light.png"),
  },
  fine: {
    dark: require("./assets/backgrounds/fine-dark.png"),
    light: require("./assets/backgrounds/fine-light.png"),
  },
}

/**
 * The page's grain under Film or Fine, tiled from its container's top left across a screen's size.
 * Its container starts at the screen's top left, so the grain stays still as a page scrolls over it
 * and lines up under the top bar's fill. On the flat page it draws nothing. `background` draws
 * another background than the one on screen, as a story does.
 */
export function Backdrop({ background: shown }: { background?: Background }) {
  const theme = useTheme()
  const current = useBackground()
  const { width, height } = useWindowDimensions()
  const background = shown ?? current
  if (background === "flat") return null
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.backdrop, { width, height }]}
    >
      <Image
        source={GRAINS[background][theme]}
        resizeMode="repeat"
        fadeDuration={0}
        style={{ width, height }}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  backdrop: { position: "absolute", top: 0, left: 0 },
})
