import type { RecordSet, SplitRecord, Splits } from "@obsidion/front-core/headless"
import { useOptionalStore } from "../useOptionalStore"

const NONE: RecordSet<SplitRecord> = { records: [], loaded: true, failed: false }

export function useSplits(session: { splits: Splits | null }): RecordSet<SplitRecord> {
  return useOptionalStore(session.splits?.view, NONE)
}
