import {
  depositProcessingObserver,
  type ReadonlyStore,
  type RecordSet,
  type SipaDeposit,
  type SipaProcessingObserver,
} from "@obsidion/front-core"
import type { DemoMode } from "../dev/demoFlag"

export function depositProcessing(
  page: Parameters<typeof depositProcessingObserver>[0] & { demo: Pick<DemoMode, "active"> },
  deposits: ReadonlyStore<RecordSet<SipaDeposit>>,
): SipaProcessingObserver | undefined {
  if (import.meta.env.DEV && page.demo.active()) return undefined
  return depositProcessingObserver(page, deposits)
}
