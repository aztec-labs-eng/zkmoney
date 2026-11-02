import { useEffect, useState } from "react"

/** A screen's commands and state, built per mount. `start` runs once the screen shows. */
export interface ScreenFlow {
  start(signal: AbortSignal): void
}

/**
 * Builds the screen's flow once per mount, starts it, and aborts it when the screen goes. A
 * StrictMode replay aborts the first start and starts it again.
 */
export function useScreenFlow<F extends ScreenFlow>(open: () => F): F {
  const [flow] = useState(open)
  useEffect(() => {
    const ended = new AbortController()
    flow.start(ended.signal)
    return () => ended.abort()
  }, [flow])
  return flow
}
