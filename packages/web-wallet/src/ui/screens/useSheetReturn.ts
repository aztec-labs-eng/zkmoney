import { useEffect, useState } from "react"

/**
 * Back from a detail to the sheet that opened it. Forgotten once the detail closes, however it
 * closes, so the same detail opened another way later has no Back.
 */
export function useSheetReturn(
  details: readonly (string | null)[],
  reopen: (sheet: string) => void,
) {
  const [opened, setOpened] = useState<{ sheet: string; detail: string } | null>(null)
  const live = opened && details.includes(opened.detail) ? opened : null
  useEffect(() => {
    if (opened && !live) setOpened(null)
  }, [opened, live])
  return {
    /** `sheet` opened `detail` in its place. */
    open: (sheet: string, detail: string) => setOpened({ sheet, detail }),
    /** Back for `detail` when a sheet opened it; `close` shuts the detail. */
    back: (detail: string | null, close: () => void) =>
      live && detail === live.detail
        ? () => {
            close()
            setOpened(null)
            reopen(live.sheet)
          }
        : undefined,
  }
}
