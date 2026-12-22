import { useEffect, useState } from "react"
import type { After, Milestone, Milestones } from "../engine/runtime/milestones"

export function useAfter(milestones: Milestones, after: After): boolean {
  const reached = (Object.keys(after) as Milestone[]).every((m) => milestones.reached(m))
  const [over, setOver] = useState<Milestones>()
  useEffect(() => {
    if (reached) return
    const unmounted = new AbortController()
    void milestones.after(after, unmounted.signal).then((ended) => ended && setOver(milestones))
    return () => unmounted.abort()
  }, [milestones, after, reached])
  return reached || over === milestones
}
