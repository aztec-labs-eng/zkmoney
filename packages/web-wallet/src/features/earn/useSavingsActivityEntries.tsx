import { useCallback, useEffect, useState, useSyncExternalStore } from "react"
import {
  EARN_TERMINAL_PHASES,
  earnMoveView,
  useCachedRecords,
  useEarnService,
  type CachedRecordSource,
  type EarnMove,
} from "@obsidion/front-core"
import type { ActivityEntry } from "../../ui/screens/useActivityEntries"
import { EarnMoveRow } from "./EarnMoveRow"
import { isMockEarnService } from "./EarnMockPanel"
import "./earn.css"

const EMPTY: CachedRecordSource<EarnMove> = {
  load: async () => {},
  list: () => [],
  onListChanged: () => () => {},
}

/** Account-side Savings transfers in the same feed as ordinary wallet activity. */
export function useSavingsActivityEntries(): { entries: ActivityEntry[]; hydrated: boolean } {
  const service = useEarnService()
  const { records, hydrated } = useCachedRecords(service ?? EMPTY)
  const subscribe = useCallback(
    (listener: () => void) => service?.subscribe(listener) ?? (() => {}),
    [service],
  )
  const getSnapshot = useCallback(() => service?.getSnapshot() ?? null, [service])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot)
  const [now, setNow] = useState(Date.now)
  const pending = records.some((move) => !EARN_TERMINAL_PHASES.has(move.phase))
  useEffect(() => {
    if (!pending) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [pending])
  if (!service || !snapshot) return { entries: [], hydrated: true }
  const options = isMockEarnService(service) ? service.viewOptions() : undefined
  const entries: ActivityEntry[] = records
    .filter((move) => move.kind !== "exit-l1")
    .map((move) => ({
      id: `savings:${move.id}`,
      ts: move.startTime,
      direction: move.kind === "stake" ? "out" : "in",
      pending: !EARN_TERMINAL_PHASES.has(move.phase),
      node: (
        <EarnMoveRow
          key={`savings:${move.id}`}
          view={earnMoveView(move, now, snapshot.health, options)}
          perspective="account"
          onCheckAgain={(id) => void service.checkAgain(id)}
        />
      ),
    }))
  return { entries, hydrated }
}
