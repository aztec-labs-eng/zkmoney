import { useMemo } from "react"
import type {
  FeedSources,
  PayDetailsStore,
  PayMethod,
  ReadonlyStore,
  SplitRecord,
  Splits,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { usePayWays } from "../payDetails/usePayWays"
import { splitPageView, type SplitPageView } from "./splitPage"
import { useSplits } from "./useSplits"

const NO_METHODS: readonly PayMethod[] = []

/** Split `index` and what its page shows; no record while it isn't on this device. */
export function useSplitPage(
  session: {
    splits: Splits | null
    feed: ReadonlyStore<FeedSources>
    payDetails: PayDetailsStore | null
  },
  index: number,
): { record?: SplitRecord; view?: SplitPageView; methods: readonly PayMethod[]; loaded: boolean } {
  const splits = useSplits(session)
  const feed = useStore(session.feed)
  const { details } = usePayWays(session)
  const record = splits.records.find((r) => r.index === index)
  const methods = details?.methods ?? NO_METHODS
  const view = useMemo(
    () =>
      record &&
      splitPageView(record, {
        requests: feed.requests,
        deposits: feed.deposits.records,
        rows: feed.rows.records,
        methods,
        operations: feed.operations.records,
      }),
    [record, feed, methods],
  )
  return { record, view, methods, loaded: splits.loaded }
}
