import * as actual from "../../../src/features/deposit/sipaProcessingObserver"
import {
  createSipaProcessingObserver,
  SIPADepositStore,
  type SIPADepositRecord,
  type SipaProcessingObserver,
} from "@obsidion/front-core"
import type { Address } from "viem"
import { getConfig } from "../../../src/config/env"
import { webStorage } from "../../../src/platform/storage/WebStorageAdapter"
import { DEMO_L1_TOKEN, DEMO_OXIDE_TUPLE } from "../../../src/dev/demoFixtures"
import { DEMO_DEPOSIT_FEE, DEMO_FPC_FUNDING_CUT } from "../../../src/dev/fakeL1Rpc"
import { depositCapacityStore } from "./capacity"
import { fixtureState } from "./control"
import { DEMO_ORIGIN, ORIGIN_PORTAL, originFixture } from "./processing-origin"

let observer: SipaProcessingObserver | undefined
const RETRY_CONTROLS =
  '[data-testid="about-limits-capacity-retry"], [data-testid="deposit-pending-reason"] button'
// `originFixture=failing` recovers only after a user retry: dev StrictMode remounts start extra lookups.
let retried = false
document.addEventListener(
  "click",
  (event) => {
    if ((event.target as Element | null)?.closest?.(RETRY_CONTROLS)) retried = true
  },
  true,
)

/**
 * The production observer over the capture's capacity stores (`?capacityFixture=`, `capacity.ts`) and the demo portal,
 * so pending-deposit reasons render without a chain. Active in demo mode with a flow fixture; the original module
 * answers otherwise.
 */
export const sipaProcessingObserver: typeof actual.sipaProcessingObserver = () => {
  if (!fixtureState()) return actual.sipaProcessingObserver()
  if (observer) return observer
  const { l1ChainId } = getConfig()
  const store = SIPADepositStore.get(webStorage)
  // The seeded demo deposits predate origin and decimals and name another chain. Read, never written, as deposits on
  // the demo portal and chain.
  const asDemo = (record: SIPADepositRecord): SIPADepositRecord => ({
    ...record,
    l1ChainId,
    tokenDecimals: record.tokenDecimals ?? 18,
    origin: record.origin ?? DEMO_ORIGIN,
  })
  observer = createSipaProcessingObserver({
    deposits: {
      get: (address) => {
        const record = store.get(address)
        return record && asDemo(record)
      },
      list: () => store.list().map(asDemo),
      onListChanged: (listener) => store.onListChanged(listener),
    },
    capacity: depositCapacityStore,
    readTerms: async () => {
      const origin = originFixture()
      if (origin === "failing" && !retried) throw new Error("capture: portal lookup failed")
      return {
        portal: (origin ? ORIGIN_PORTAL : DEMO_OXIDE_TUPLE.portal) as Address,
        token: DEMO_L1_TOKEN,
        depositFee: DEMO_DEPOSIT_FEE,
        fpcFundingCut: DEMO_FPC_FUNDING_CUT,
      }
    },
    l1ChainId,
  })
  return observer
}
