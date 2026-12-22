import { atOrBelow } from "@obsidion/web-ds"
import { useCallback, useMemo, useSyncExternalStore } from "react"

export function useMediaQuery(query: string): boolean {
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

export function usePhoneLayout(): boolean {
  return useMediaQuery(atOrBelow("phone"))
}

export function useCompactLayout(): boolean {
  return useMediaQuery(atOrBelow("compact"))
}
