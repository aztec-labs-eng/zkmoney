import type { RecordSet, SplitRecord, Splits } from "@obsidion/front-core/headless"
import { useOptionalStore } from "../useOptionalStore"

const NONE: RecordSet<SplitRecord> = { records: [], loaded: true, failed: false }

/** The account's split bills; none for a visitor. */
export function useSplits(session: { splits: Splits | null }): RecordSet<SplitRecord> {
  return useOptionalStore(session.splits?.view, NONE)
}
