import { useMemo } from "react"
import type {
  PayDetails,
  PayDetailsRecord,
  PayDetailsStore,
  RecordSet,
} from "@obsidion/front-core/headless"
import { useOptionalStore } from "../useOptionalStore"

const NONE: RecordSet<PayDetailsRecord> = { records: [], loaded: true, failed: false }

/** The account's saved ways to pay; none for a visitor. */
export function usePayWays(session: { payDetails: PayDetailsStore | null }): {
  details?: PayDetails
  loaded: boolean
} {
  const set = useOptionalStore(session.payDetails?.view, NONE)
  const record = set.records[0]
  return useMemo(
    () => ({
      details: record && { lastId: record.lastId, methods: record.methods },
      loaded: set.loaded,
    }),
    [record, set.loaded],
  )
}
