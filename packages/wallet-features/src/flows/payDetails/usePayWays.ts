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

export function usePayWays(session: { payDetails: PayDetailsStore | null }): {
  details?: PayDetails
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
