import { useState } from "react"
import {
  memoryStore,
  type Page,
  type Session,
  type SplitRecord,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import {
  NO_SPLIT_CANCELS,
  selectCancellingSplits,
  type SplitCancelsSeen,
  type SplitEntry,
} from "../../splits/splitFeed"

const NO_CLOCK = memoryStore(0).readonly

/** The rows Requests keeps for splits being cancelled ({@link selectCancellingSplits}). */
export function useCancellingSplits(
  session: Pick<Session, "operations"> & { page: Pick<Page, "seconds" | "now"> },
  splits: readonly SplitRecord[],
): SplitEntry[] {
  const [seen, see] = useState<SplitCancelsSeen>(NO_SPLIT_CANCELS)
  const folding = Object.keys(seen.folding).length > 0
  const tick = useStore(folding ? session.page.seconds : NO_CLOCK)
  const { records } = useStore(session.operations.view)
  const next = selectCancellingSplits(splits, records, seen, folding ? tick : session.page.now())
  if (next.seen !== seen) see(next.seen)
  return next.entries
}
