import { bestEffortSync } from "@obsidion/core/errors"
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core"
import { deviceStorage } from "./rollupStorage"

export const THEMES = ["dark", "light"] as const
export type Theme = (typeof THEMES)[number]
const DEFAULT_THEME: Theme = "dark"

export const THEME_KEY = "webwallet.theme"

const BAR_COLOR: Record<Theme, string> = { dark: "#181818", light: "#fdfdfd" }

export interface PageTheme {
  current: ReadonlyStore<Theme>
  set(theme: Theme): void
}

export function nextTheme(theme: Theme): Theme {
  return THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length]
}

export function pageTheme(
  root: Pick<HTMLElement, "dataset">,
  themeColor?: Pick<HTMLMetaElement, "content"> | null,
): PageTheme {
  const applied = THEMES.find((theme) => theme === root.dataset.theme)
  const current = memoryStore<Theme>(applied ?? DEFAULT_THEME)
  return {
    current: current.readonly,
    set(theme) {
      if (theme === DEFAULT_THEME) delete root.dataset.theme
      else root.dataset.theme = theme
      if (themeColor) themeColor.content = BAR_COLOR[theme]
      current.set(theme)
      bestEffortSync(
        "storage.unavailable",
        () => deviceStorage.setItem(THEME_KEY, theme),
        undefined,
      )
    },
  }
}
