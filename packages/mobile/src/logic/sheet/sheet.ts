/** A press that opens a sheet over the app's pages, or a sheet's close. */
export type SheetChange<S> = { open: S } | { close: S }

/**
 * The sheet open over the app's pages after `change`. One is open at a time: a press that opens a
 * sheet replaces the one open, and a close closes only its own sheet. On an iPhone, iOS reports a
 * sheet the person swiped away only once it has slid off, so a quick press can open the next sheet
 * first, and the swiped sheet's close then comes late or not at all. Kept apart, the swiped sheet
 * would stay open under the next one and rise again when that one closed.
 */
export function sheetAfter<S>(open: S | undefined, change: SheetChange<S>): S | undefined {
  if ("open" in change) return change.open
  return open === change.close ? undefined : open
}
