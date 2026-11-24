import { useSyncExternalStore } from "react"
import {
  StyleSheet,
  useColorScheme,
  type ImageStyle,
  type TextStyle,
  type ViewStyle,
} from "react-native"
import { themes, type Theme } from "../core/src/tokens"
import { backgrounds, palettes, type Background, type Palette } from "./tokens"

/**
 * The theme on screen: light when the app shows light, dark otherwise. The app follows the phone's
 * appearance unless its Settings force one, which it does through React Native's `Appearance`.
 */
export function useTheme(): Theme {
  return useColorScheme() === "light" ? "light" : "dark"
}

let background: Background = "flat"
const listeners = new Set<() => void>()

/**
 * Sets the page's background for every component, as the app's Settings pick it. The app sets it
 * before its first frame; until then, components draw the flat page.
 */
export function setBackground(next: Background) {
  if (next === background) return
  background = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** The page's background on screen. */
export function useBackground(): Background {
  return useSyncExternalStore(subscribe, () => background)
}

/** The palette of the theme and background on screen. */
export function usePalette(): Palette {
  return palettes[useTheme()][useBackground()]
}

/**
 * A hook that gives a component its styles in the theme and background on screen. `build` runs once
 * for each theme and background, when the module loads.
 */
export function themedStyles<T extends Record<string, ViewStyle | TextStyle | ImageStyle>>(
  build: (palette: Palette) => T,
) {
  const sheets = Object.fromEntries(
    themes.map((theme) => [
      theme,
      Object.fromEntries(
        backgrounds.map((under) => [under, StyleSheet.create(build(palettes[theme][under]))]),
      ),
    ]),
  ) as Readonly<Record<Theme, Readonly<Record<Background, T>>>>
  return (): T => sheets[useTheme()][useBackground()]
}
