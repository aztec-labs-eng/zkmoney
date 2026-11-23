/** Route state for New request opened from the top bar's code button: no back arrow on a desktop. */
export const RECEIVE_FROM_TOP_BAR = { from: "top-bar" } as const

/** Whether New request was opened from the top bar, read from its route state. */
export const openedFromTopBar = (state: unknown) =>
  (state as { from?: unknown } | null)?.from === RECEIVE_FROM_TOP_BAR.from
