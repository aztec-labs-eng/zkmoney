import { atOrBelow } from "@obsidion/web-ds"
import { useCallback, useMemo, useSyncExternalStore } from "react"

/** Whether the CSS media `query` matches, following its changes. */
export function useMediaQuery(query: string): boolean {
  // jsdom has no matchMedia; without it no query matches.
  const media = useMemo(
    () =>
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia(query)
        : undefined,
    [query],
  )
  const subscribe = useCallback(
    (notify: () => void) => {
      media?.addEventListener("change", notify)
      return () => media?.removeEventListener("change", notify)
    },
    [media],
  )
  return useSyncExternalStore(
    subscribe,
    () => media?.matches ?? false,
    () => false,
  )
}

/** Matches the phone media queries in shell.css. */
export function usePhoneLayout(): boolean {
  return useMediaQuery(atOrBelow("phone"))
}

/** At or below --breakpoint-compact: beside the narrow side navigation, a row too wide for the
    column takes its phone layout. Phone behavior, such as a native share, stays on usePhoneLayout. */
export function useCompactLayout(): boolean {
  return useMediaQuery(atOrBelow("compact"))
}
