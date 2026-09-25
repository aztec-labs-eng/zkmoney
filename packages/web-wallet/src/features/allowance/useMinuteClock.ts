import { useEffect, useState } from "react"

/** Wall time, refreshed every 30 s while `active`, for a renewal wait shown to the minute. */
export function useMinuteClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [active])
  return now
}
