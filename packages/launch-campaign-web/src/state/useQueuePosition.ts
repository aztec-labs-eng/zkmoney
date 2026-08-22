// The real queue position from the backend (/api/admission). Production never shows the mock
// feed's position: while the real one is unknown the UI renders a placeholder. Front-end-only
// dev (dev tools on, backend unreachable) falls back to the mock feed so local flows and the
// dev window's position knob keep working.

import { useEffect, useState } from "react"
import { DEV_TOOLS_ENABLED, getQueueStats, subscribeQueueStats } from "../mocks"
import { fetchQueuePosition } from "../rewards"

/** Others joining changes the rank between visits; refresh keeps a long-open tab honest. */
const REFRESH_MS = 30_000

export function useQueuePosition(): number | null {
  const [position, setPosition] = useState<number | null>(null)
  const [useMock, setUseMock] = useState(false)

  useEffect(() => {
    let cancelled = false
    const load = () =>
      void fetchQueuePosition().then((pos) => {
        if (cancelled) return
        if (pos !== null) {
          setUseMock(false)
          setPosition(pos)
        } else if (DEV_TOOLS_ENABLED) {
          setUseMock(true)
        }
      })
    load()
    const timer = setInterval(load, REFRESH_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    if (!useMock) return
    setPosition(getQueueStats().position)
    return subscribeQueueStats((stats) => setPosition(stats.position))
  }, [useMock])

  return position
}
