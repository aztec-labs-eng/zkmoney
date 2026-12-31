/** A press that opens a sheet over the app's pages, or a sheet's close. */
export type SheetChange<S> = { open: S } | { close: S }

/** The sheet open over the app's pages, and how many sheets have opened. */
export interface PageSheets<S> {
  sheet?: S
  /** Counts the sheets opened. The open sheet shows under this count as its key. */
  opens: number
}

export const NO_PAGE_SHEET: PageSheets<never> = { opens: 0 }

/**
 * The sheets after `change`. One is open at a time: a press that opens a sheet replaces the one
 * open, and a close closes only its own sheet. On an iPhone, iOS reports a sheet the person swiped
 * away only once it has slid off, so a quick press can open the next sheet first, and the swiped
 * sheet's close then comes late or not at all. Kept apart, the swiped sheet would stay open under
 * the next one and rise again when that one closed.
 *
 * Each opened sheet takes the next count as its key. A sheet that reopens like the one sliding off,
 * such as Send right after Send, is otherwise the same sheet to `Sheet.Presence`: it takes the
 * sliding sheet's place at once, and that sheet's late close then closes it.
 */
export function sheetAfter<S>(sheets: PageSheets<S>, change: SheetChange<S>): PageSheets<S> {
  if ("open" in change) return { sheet: change.open, opens: sheets.opens + 1 }
  return sheets.sheet === change.close ? { ...sheets, sheet: undefined } : sheets
}
