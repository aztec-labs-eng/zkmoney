import type { EnginePrefs } from "../protocol"

const KEY = "zkm.prefs"

/**
 * The phone's settings in `storage`, which a sign-out leaves: it deletes the engine's stores alone.
 * Unreadable settings read as none set.
 */
export function pagePrefs(storage: Storage) {
  return {
    read(): EnginePrefs {
      try {
        const saved: unknown = JSON.parse(storage.getItem(KEY) ?? "{}")
        return { hideBalances: (saved as Partial<EnginePrefs>).hideBalances === true }
      } catch {
        return { hideBalances: false }
      }
    },
    write(prefs: EnginePrefs) {
      storage.setItem(KEY, JSON.stringify(prefs))
    },
  }
}
