/** What the user set on this phone, which outlives a sign-out as the web wallet's device settings do. */

export interface EnginePrefs {
  /** The figures show as dots, as the web wallet's eye hides them. */
  hideBalances: boolean
}

export interface PrefsRequests {
  /** Changes the settings it names, and keeps them for the next time the page opens. */
  savePrefs: { params: Partial<EnginePrefs>; result: null }
}
