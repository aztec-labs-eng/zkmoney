import type { Background } from "@obsidion/mobile-ds"

/** The theme Settings offer: the phone's own, or light or dark whatever the phone shows. */
export type ThemeChoice = "system" | "light" | "dark"

/** What Settings' Appearance picked. */
export interface AppearanceChoice {
  theme: ThemeChoice
  background: Background
}

/** A phone that kept no choice follows its own theme, over Film. */
export const DEFAULT_APPEARANCE: AppearanceChoice = { theme: "system", background: "film" }

const THEMES: Readonly<Record<ThemeChoice, true>> = { system: true, light: true, dark: true }
const BACKGROUNDS: Readonly<Record<Background, true>> = { flat: true, film: true, fine: true }

/** The choice the phone kept, as the JSON the app wrote. A part it lacks or cannot read takes the default's. */
export function appearanceFrom(json: string | null): AppearanceChoice {
  let fields: { theme?: unknown; background?: unknown } = {}
  try {
    const parsed: unknown = JSON.parse(json ?? "{}")
    if (parsed && typeof parsed === "object") fields = parsed
  } catch {
    // Unreadable: the defaults.
  }
  const { theme, background } = fields
  return {
    theme:
      typeof theme === "string" && Object.hasOwn(THEMES, theme)
        ? (theme as ThemeChoice)
        : DEFAULT_APPEARANCE.theme,
    background:
      typeof background === "string" && Object.hasOwn(BACKGROUNDS, background)
        ? (background as Background)
        : DEFAULT_APPEARANCE.background,
  }
}

/** What the choice needs of the native module, so a test can stand in for it. */
export interface AppearanceNative {
  appearance(): string | null
  setAppearance(json: string): void
}

/** The look Settings picked, as the app's screens read and change it. */
export interface Appearance {
  /** For `useSyncExternalStore`: the same object until the choice changes. */
  get(): AppearanceChoice
  subscribe(listener: () => void): () => void
  /** Picks a theme or a background: shows it at once, and keeps it on the phone for the next launch. */
  set(change: Partial<AppearanceChoice>): void
}

/**
 * The look Settings picked, read from the phone at once and handed to `show`, which hands its theme
 * to React Native and its background to the design system. It shows as this returns, so a call
 * before the first render draws the first frame in it.
 */
export function createAppearance(
  native: AppearanceNative,
  show: (choice: AppearanceChoice) => void,
): Appearance {
  let choice = appearanceFrom(native.appearance())
  show(choice)
  const listeners = new Set<() => void>()
  return {
    get: () => choice,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    set(change) {
      const next = { ...choice, ...change }
      if (next.theme === choice.theme && next.background === choice.background) return
      choice = next
      show(choice)
      native.setAppearance(JSON.stringify(choice))
      for (const listener of listeners) listener()
    },
  }
}
