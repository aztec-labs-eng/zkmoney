import { useEffect, useRef, useState } from "react"

/** How often a short link that isn't on chain yet is looked up again. */
const SHORT_LINK_RETRY_MS = 5_000

/**
 * Look a short link up until its announcing tx lands, then hand what it stands for to `open`.
 * `refusal` names an error that ends the lookup; the hook returns its message.
 */
export function useShortLinkLookup<T>(
  resolve: (() => Promise<T | undefined>) | undefined,
  open: (found: T) => void,
  refusal?: (error: unknown) => string | undefined,
): string | undefined {
  const [refused, setRefused] = useState<string>()
  const latest = useRef({ open, refusal })
  latest.current = { open, refusal }

  // eslint-disable-next-line local/effect-hook -- ZKM-1941
  useEffect(() => {
    if (!resolve) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    const attempt = async () => {
      try {
        const found = await resolve()
        if (stopped) return
        if (found) return latest.current.open(found)
      } catch (e) {
        if (stopped) return
        const message = latest.current.refusal?.(e)
        if (message) return setRefused(message)
        console.warn("[short link] lookup failed:", e)
      }
      // eslint-disable-next-line local/timer-in-view -- ZKM-1941
      timer = setTimeout(() => void attempt(), SHORT_LINK_RETRY_MS)
    }
    void attempt()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [resolve])

  return refused
}
