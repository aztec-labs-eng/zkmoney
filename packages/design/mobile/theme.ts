import {
  StyleSheet,
  useColorScheme,
  type ImageStyle,
  type TextStyle,
  type ViewStyle,
} from "react-native"
import type { Theme } from "../core/src/tokens"
import { palettes, type Palette } from "./tokens"

/** The theme the phone's appearance picks: light when it is set to light, dark otherwise. */
function useTheme(): Theme {
  return useColorScheme() === "light" ? "light" : "dark"
}

/** The palette of the theme the phone's appearance picks. */
export function usePalette(): Palette {
  return palettes[useTheme()]
}

/**
 * A hook that gives a component its styles in the theme the phone's appearance picks. `build`
 * runs once for each theme, when the module loads.
 */
export function themedStyles<T extends Record<string, ViewStyle | TextStyle | ImageStyle>>(
  build: (palette: Palette) => T,
) {
  const sheets: Readonly<Record<Theme, T>> = {
    dark: StyleSheet.create(build(palettes.dark)),
    light: StyleSheet.create(build(palettes.light)),
  }
  return (): T => sheets[useTheme()]
}
