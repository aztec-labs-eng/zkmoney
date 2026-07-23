import { useEffect, useState } from "react"

/** Current epoch ms, refreshed every 60s. Drives time-based row filtering (request expiry) at minute granularity. */
export function useMinuteTick(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(interval)
  }, [])
  return now
}
