import { useCallback, useSyncExternalStore } from "react"

const lists = new Map<string, MediaQueryList>()
const getMedia = (query: string) => {
  // jsdom has no matchMedia; without it no query matches.
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined
  let media = lists.get(query)
  if (!media) {
    media = window.matchMedia(query)
    lists.set(query, media)
  }
  return media
}

/** Whether the CSS media `query` matches, following its changes. */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (notify: () => void) => {
      const current = getMedia(query)
      current?.addEventListener("change", notify)
      return () => current?.removeEventListener("change", notify)
    },
    [query],
  )
  return useSyncExternalStore(
    subscribe,
    () => getMedia(query)?.matches ?? false,
    () => false,
  )
}

/** Matches the phone media queries in shell.css. */
export function usePhoneLayout(): boolean {
  return useMediaQuery("(max-width: 640px)")
}
