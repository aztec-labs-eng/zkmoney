/**
 * The page's pending-deposit processing observer. The UI capture replaces this module to drive capacity states without
 * a chain.
 */
import {
  depositProcessingObserver,
  type ReadonlyStore,
  type RecordSet,
  type SipaDeposit,
  type SipaProcessingObserver,
} from "@obsidion/front-core"
import { isDemoMode } from "../dev/demoFlag"

/** Undefined in demo mode, which has no L1 chain to read. */
export function depositProcessing(
  page: Parameters<typeof depositProcessingObserver>[0],
  deposits: ReadonlyStore<RecordSet<SipaDeposit>>,
): SipaProcessingObserver | undefined {
  if (import.meta.env.DEV && isDemoMode()) return undefined
  return depositProcessingObserver(page, deposits)
}
