import {
  createPortalCapacityStore,
  portalCapacityKey,
  type PortalCapacityKey,
  type PortalCapacityStore,
} from "@obsidion/front-core"
import type { Page } from "../../src/app/sessionDeps"
import { testQuery } from "./query"

export interface CapacityFake {
  store(key: PortalCapacityKey): PortalCapacityStore
  activeKey(rowToken?: string): Promise<PortalCapacityKey>
}

export function fakeCapacityOn(page: Pick<Page, "capacity" | "chain">, fake: CapacityFake): void {
  const keys = testQuery()<[string | undefined], PortalCapacityKey>("capacityKey", {
    load: (rowToken) => fake.activeKey(rowToken),
  })
  Object.assign(page, { capacity: { store: (key: PortalCapacityKey) => fake.store(key) } })
  Object.assign(page.chain, { capacityKey: (rowToken?: string) => keys(rowToken) })
}

export const FAKE_ACTIVE_KEY: PortalCapacityKey = {
  chainId: 11155111,
  portal: "0x1111111111111111111111111111111111111111",
  token: "0x2222222222222222222222222222222222222222",
}

export interface FakeCapacity {
  availableAtomic: bigint
  globalLimitAtomic?: bigint
  readFails?: boolean
  keyFails?: boolean
  keys?: string[]
  rowTokens?: (string | undefined)[]
  epoch?: number
}

export function fakeCapacityStore(capacity: FakeCapacity): CapacityFake {
  const stores = new Map<string, PortalCapacityStore>()
  return {
    activeKey: async (rowToken) => {
      capacity.rowTokens?.push(rowToken)
      if (capacity.keyFails) throw new Error("manifest unavailable")
      return FAKE_ACTIVE_KEY
    },
    store: (bucket) => {
      const key = portalCapacityKey(bucket)
      const id = `${key.chainId}|${key.portal}|${key.token}`
      capacity.keys?.push(id)
      const storeId = `${capacity.epoch ?? 0}|${id}`
      let store = stores.get(storeId)
      if (!store) {
        let block = 0n
        store = createPortalCapacityStore(key, {
          read: async () => {
            if (capacity.readFails) throw new Error("capacity read failed")
            block += 1n
            return {
              ...key,
              decimals: 18,
              blockNumber: block,
              blockTimestamp: BigInt(Math.floor(Date.now() / 1000)),
              rateAtomicPerSecond: 10n ** 18n,
              globalLimitAtomic: capacity.globalLimitAtomic ?? 100_000n * 10n ** 18n,
              availableAtomic: capacity.availableAtomic,
              txAmountCapAtomic: 5166n * 10n ** 18n,
            }
          },
          policy: { maxHeadAgeMs: Infinity },
          now: () => Date.now(),
          query: testQuery(),
        })
        stores.set(storeId, store)
      }
      return store
    },
  }
}
