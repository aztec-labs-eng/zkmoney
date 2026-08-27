// The real queue position from the backend (/api/rewards). Production never shows the mock
// feed's position: while the real one is unknown the UI renders a placeholder. Front-end-only
// dev (dev tools on, backend unreachable) falls back to the mock feed so local flows and the
// dev window's position knob keep working; a signed-out answer is NOT that case, so a sheet
// mounted before sign-in never shows a mock rank.

import { useEffect, useState } from "react"
import { DEV_TOOLS_ENABLED, getQueueStats, subscribeQueueStats } from "../mocks"
import { fetchQueuePosition } from "../rewards"

/** Others joining changes the rank between visits; refresh keeps a long-open tab honest. */
const REFRESH_MS = 30_000

/** `refreshKey` changing refetches at once: pass what the caller knows just changed the rank
 * (e.g. the sign-in a reservation performs) instead of waiting out the refresh interval. */
export function useQueuePosition(refreshKey: unknown = undefined): number | null {
  const [position, setPosition] = useState<number | null>(null)
  const [useMock, setUseMock] = useState(false)

  useEffect(() => {
    let cancelled = false
    const load = () =>
      void fetchQueuePosition().then((result) => {
        if (cancelled) return
        if (result.kind === "position") {
          setUseMock(false)
          setPosition(result.position)
        } else if (result.kind === "unavailable" && DEV_TOOLS_ENABLED) {
          setUseMock(true)
        }
      })
    load()
    const timer = setInterval(load, REFRESH_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [refreshKey])

  useEffect(() => {
    if (!useMock) return
    setPosition(getQueueStats().position)
    return subscribeQueueStats((stats) => setPosition(stats.position))
  }, [useMock])

  return position
}
