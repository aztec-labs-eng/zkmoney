/**
 * The features a build turns on, which `app.config.ts` sets for each variant in `extra.features`. A
 * feature that should not reach the store build yet is on in staging and off in production (Théo,
 * 2026-12-16).
 */
export interface Features {
  /**
   * The multi-passkey flow: a second key at sign-up, Account protection, a later key's add, and
   * payments a phone key signs.
   */
  multiPasskey: boolean
  /**
   * The search dock: one bar at the foot of the shell, a grid button that lists the tabs and the
   * search at full width, in place of the tab bar and the top bar's search.
   */
  searchDock: boolean
  /**
   * Paying a split link: its pages open the app on Android, and the page reads it. The app reads
   * nothing of it: a page without it never answers `split`.
   */
  splitBill: boolean
}

/** The build's features. A feature `extra` doesn't turn on is off. */
export function featuresOf(extra: unknown): Features {
  const named = (
    extra as { features?: Partial<Record<keyof Features, unknown>> } | null | undefined
  )?.features
  return {
    multiPasskey: named?.multiPasskey === true,
    searchDock: named?.searchDock === true,
    splitBill: named?.splitBill === true,
  }
}
