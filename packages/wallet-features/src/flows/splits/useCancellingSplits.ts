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
  withCancellingSplits,
  type ListedItem,
  type SplitCancelsSeen,
} from "../../splits/splitFeed"

const NO_CLOCK = memoryStore(0).readonly

/** Requests' `listed` rows with each split being cancelled shown as its cancel goes ({@link withCancellingSplits}). */
export function useCancellingSplits(
  session: Pick<Session, "operations"> & { page: Pick<Page, "seconds" | "now"> },
  listed: readonly ListedItem[],
  splits: readonly SplitRecord[],
): ListedItem[] {
  const [seen, see] = useState<SplitCancelsSeen>(NO_SPLIT_CANCELS)
  const folding = Object.keys(seen.folding).length > 0
  const tick = useStore(folding ? session.page.seconds : NO_CLOCK)
  const { records } = useStore(session.operations.view)
  const next = withCancellingSplits(
    listed,
    splits,
    records,
    seen,
    folding ? tick : session.page.now(),
  )
  if (next.seen !== seen) see(next.seen)
  return next.listed
}
