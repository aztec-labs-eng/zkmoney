/** The theme Settings offer: the phone's own, or light or dark whatever the phone shows. */
export type ThemeChoice = "system" | "light" | "dark"

/** What Settings' Appearance picked. */
export interface AppearanceChoice {
  theme: ThemeChoice
}

/** A phone that kept no choice follows its own theme. */
export const DEFAULT_APPEARANCE: AppearanceChoice = { theme: "system" }

const THEMES: Readonly<Record<ThemeChoice, true>> = { system: true, light: true, dark: true }

/**
 * The choice the phone kept, as the JSON the app wrote. A theme it lacks or cannot read takes the
 * default's, and any other field, such as the page background earlier builds kept, is dropped.
 */
export function appearanceFrom(json: string | null): AppearanceChoice {
  let fields: { theme?: unknown } = {}
  try {
    const parsed: unknown = JSON.parse(json ?? "{}")
    if (parsed && typeof parsed === "object") fields = parsed
  } catch {
    // Unreadable: the defaults.
  }
  const { theme } = fields
  return {
    theme:
      typeof theme === "string" && Object.hasOwn(THEMES, theme)
        ? (theme as ThemeChoice)
        : DEFAULT_APPEARANCE.theme,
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
  /** Picks a theme: shows it at once, and keeps it on the phone for the next launch. */
  set(choice: AppearanceChoice): void
}

/**
 * The look Settings picked, read from the phone at once and handed to `show`, which hands its theme
 * to React Native. It shows as this returns, so a call before the first render draws the first
 * frame in it.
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
    set(next) {
      if (next.theme === choice.theme) return
      choice = { theme: next.theme }
      show(choice)
      native.setAppearance(JSON.stringify(choice))
      for (const listener of listeners) listener()
    },
  }
}
