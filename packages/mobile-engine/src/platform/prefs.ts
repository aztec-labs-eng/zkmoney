import type { EnginePrefs } from "../protocol"

const KEY = "zkm.prefs"

const NONE_SET: EnginePrefs = { hideBalances: false, biometricUnlock: true }

/**
 * The phone's settings in `storage`, which a sign-out leaves: it deletes the engine's stores alone.
 * Unreadable settings read as none set.
 */
export function pagePrefs(storage: Storage) {
  return {
    read(): EnginePrefs {
      try {
        const saved = (JSON.parse(storage.getItem(KEY) ?? "{}") ?? {}) as Partial<EnginePrefs>
        return {
          hideBalances: saved.hideBalances === true,
          biometricUnlock: saved.biometricUnlock !== false,
          ...(typeof saved.analyticsConsent === "boolean" && {
            analyticsConsent: saved.analyticsConsent,
          }),
        }
      } catch {
        return NONE_SET
      }
    },
    write(prefs: EnginePrefs) {
      storage.setItem(KEY, JSON.stringify(prefs))
    },
  }
}
