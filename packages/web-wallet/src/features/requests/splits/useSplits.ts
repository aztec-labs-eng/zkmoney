import { useMemo } from "react"
import {
  splitView,
  useStore,
  type RecordSet,
  type SplitRecord,
  type SplitView,
} from "@obsidion/front-core"
import { memoryStore } from "@obsidion/front-core"
import { useSession } from "../../../session/session"

const NO_SPLITS = memoryStore<RecordSet<SplitRecord>>({
  records: [],
  loaded: true,
  failed: false,
}).readonly

/** The account's split bills with a share still owed, newest first. */
export function useOpenSplits(): SplitView[] {
  const session = useSession()
  const records = useStore(session.splits?.view ?? NO_SPLITS, (set) => set.records)
  const requests = useStore(session.requests.view)
  return useMemo(
    () =>
      records
        .map((record) => splitView(record, requests))
        .filter((view) => !view.done)
        .sort((a, b) => b.split.createdAt - a.split.createdAt),
    [records, requests],
  )
}
