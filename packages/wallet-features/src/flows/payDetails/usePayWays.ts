import { useMemo } from "react"
import type {
  PayDetails,
  PayDetailsRecord,
  PayDetailsStore,
  RecordSet,
} from "@obsidion/front-core/headless"
import { useOptionalStore } from "../useOptionalStore"

const EMPTY: readonly number[] = []
const NONE: RecordSet<PayDetailsRecord> = { records: [], loaded: true, failed: false }

/** The account's saved ways to pay; none for a visitor. */
export function usePayWays(session: { payDetails: PayDetailsStore | null }): {
  details?: PayDetails
  /** The ids of the ways this device leaves off its receive link. */
  hidden: readonly number[]
  loaded: boolean
} {
  const set = useOptionalStore(session.payDetails?.view, NONE)
  const record = set.records[0]
  return useMemo(
    () => ({
      details: record && { lastId: record.lastId, methods: record.methods },
      hidden: record?.hidden ?? EMPTY,
      loaded: set.loaded,
    }),
    [record, set.loaded],
  )
}
