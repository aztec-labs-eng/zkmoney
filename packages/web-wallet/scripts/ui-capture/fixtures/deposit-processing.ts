import * as actual from "../../../src/app/depositProcessing"
import { createPace } from "@obsidion/core/cadence"
import {
  createSipaProcessingObserver,
  derived,
  memoryStore,
  queries,
  type SipaDeposit,
} from "@obsidion/front-core"
import { depositCapacityStore } from "./capacity"
import { fixtureState } from "./control"
import { DEMO_ORIGIN, captureSipaPortalTerms } from "./processing-origin"

export const depositProcessing: typeof actual.depositProcessing = (page, deposits) => {
  if (!fixtureState()) return actual.depositProcessing(page, deposits)
  const { l1ChainId } = page.config
  const asDemo = (record: SipaDeposit): SipaDeposit => ({
    ...record,
    l1ChainId,
    tokenDecimals: record.tokenDecimals ?? 18,
    origin: record.origin ?? DEMO_ORIGIN,
  })
  return createSipaProcessingObserver({
    deposits: derived([deposits], (set) => ({ ...set, records: set.records.map(asDemo) })),
    capacity: (key) => depositCapacityStore(page, key),
    now: page.now,
    seconds: page.seconds,
    terms: queries({ pace: createPace(), visible: memoryStore(true).readonly, now: Date.now })(
      "captureSipaPortalTerms",
      { load: captureSipaPortalTerms },
    ),
    l1ChainId,
  })
}
