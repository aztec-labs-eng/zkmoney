import type { Session } from "@obsidion/front-core/headless"
import { useEffect, useState } from "react"
import { elapsedSince } from "../../cutover/cutoverView"

/** How long `active` has held, on the page's clock; undefined before it first holds. */
export function useElapsed(session: Pick<Session, "page">, active: boolean): number | undefined {
  const { now } = session.page
  const [since, setSince] = useState<number>()
  const [at, setAt] = useState(now)
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (!active) return
    setSince((started) => started ?? now())
    // eslint-disable-next-line local/timer-in-view -- ZKM-1625
    const timer = setInterval(() => setAt(now()), 30_000)
    return () => clearInterval(timer)
  }, [active, now])
  return elapsedSince(since, at)
}
