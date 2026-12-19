import {
  StyleSheet,
  useColorScheme,
  type ImageStyle,
  type TextStyle,
  type ViewStyle,
} from "react-native"
import type { Theme } from "../core/src/tokens"
import { palettes, type Palette } from "./tokens"

/**
 * The theme on screen: light when the app shows light, dark otherwise. The app follows the phone's
 * appearance unless its Settings force one, which it does through React Native's `Appearance`.
 */
export function useTheme(): Theme {
  return useColorScheme() === "light" ? "light" : "dark"
}

/** The palette of the theme on screen. */
export function usePalette(): Palette {
  return palettes[useTheme()]
}

/**
 * A hook that gives a component its styles in the theme on screen. `build` runs once for each
 * theme, when the module loads.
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
