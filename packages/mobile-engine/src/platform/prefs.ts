import type { EnginePrefs } from "../protocol"

const KEY = "zkm.prefs"

/**
 * The phone's settings in the page's local storage, or in `storage`, which a sign-out leaves: it
 * deletes the page's stores alone. Unreadable settings, or storage the page cannot reach, read as
 * none set.
 */
export function pagePrefs(storage?: Storage) {
  return {
    read(): EnginePrefs {
      try {
        const saved = (JSON.parse((storage ?? localStorage).getItem(KEY) ?? "{}") ??
          {}) as Partial<EnginePrefs>
        return {
          hideBalances: saved.hideBalances === true,
          ...(typeof saved.analyticsConsent === "boolean" && {
            analyticsConsent: saved.analyticsConsent,
          }),
        }
      } catch {
        return { hideBalances: false }
      }
    },
    write(prefs: EnginePrefs) {
      const kept = storage ?? localStorage
      kept.setItem(KEY, JSON.stringify(prefs))
    },
  }
}
