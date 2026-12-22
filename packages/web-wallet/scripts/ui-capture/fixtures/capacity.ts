import * as actual from "@obsidion/front-core"
import { createPace } from "@obsidion/core/cadence"
import {
  createPortalCapacityStore,
  memoryStore,
  portalCapacityKey,
  queries,
  type PortalCapacityKey,
  type PortalCapacityStore,
} from "@obsidion/front-core"
import type { PortalCapacitySnapshot } from "@obsidion/sdk"
import { DEMO_OXIDE_TUPLE } from "../../../src/dev/demoFixtures"
import { DEMO_L1_CHAIN_ID } from "../../../src/dev/demoProfile"
import { DEMO_TX_AMOUNT_CAP } from "../../../src/dev/fakeL1Rpc"
import { captureDemo } from "./control"
import { ORIGIN_PORTAL } from "./processing-origin"
import { ETH_ROW_CAP, investFixture, PORTAL as ETH_PORTAL, WETH } from "./invest-seed"
export * from "@obsidion/front-core"

const STATES = ["fits", "low", "short", "empty", "unavailable", "clock-ahead", "clears"] as const
type CapacityState = (typeof STATES)[number]
const KEY = "ui-capture.capacity-state"
const DAI = 10n ** 18n

function capacityState(): CapacityState {
  const requested = new URLSearchParams(location.search).get("capacityFixture")
  const value = requested ?? sessionStorage.getItem(KEY) ?? "fits"
  if (!STATES.includes(value as CapacityState))
    throw new Error(`Unknown capacity fixture: ${value}`)
  sessionStorage.setItem(KEY, value)
  return value as CapacityState
}

const AVAILABLE: Record<Exclude<CapacityState, "unavailable" | "clears">, bigint> = {
  "fits": 48_250n * DAI,
  "low": 1_200n * DAI,
  "short": 500n * DAI,
  "empty": 0n,
  "clock-ahead": 48_250n * DAI,
}

const CHECK_AGAIN = [
  '[data-testid="deposit-pending-reason"] > button',
  '[data-testid="about-limits-capacity-retry"]',
  '[data-testid="funding-capacity-retry"]',
].join(", ")
let checkedAgain = false
document.addEventListener(
  "click",
  (event) => {
    if ((event.target as Element | null)?.closest?.(CHECK_AGAIN)) checkedAgain = true
  },
  true,
)

function originAvailable(): bigint {
  const value = new URLSearchParams(location.search).get("originCapacity")
  if (value === null) return 700n * DAI
  if (value === "empty") return 0n
  if (value === "short") return DAI / 2n
  throw new Error(`Unknown origin capacity fixture: ${value}`)
}

const ethAvailable = (dai: bigint) => dai / 1_000n

function read(key: PortalCapacityKey): Promise<PortalCapacitySnapshot> {
  const state = capacityState()
  if (state === "unavailable") return Promise.reject(new Error("capture: capacity read failed"))
  const eth = key.token.toLowerCase() === WETH.toLowerCase()
  const skew = state === "clock-ahead" ? 2 * 3600 : 0
  return Promise.resolve({
    chainId: key.chainId,
    portal: key.portal,
    token: key.token,
    decimals: 18,
    blockNumber: BigInt(Math.floor(Date.now() / 12_000)),
    blockTimestamp: BigInt(Math.floor(Date.now() / 1000) - skew),
    rateAtomicPerSecond: (eth ? 100n * DAI : 100_000n * DAI) / 86_400n,
    globalLimitAtomic: eth ? 100n * DAI : 100_000n * DAI,
    availableAtomic:
      key.portal.toLowerCase() === ORIGIN_PORTAL
        ? originAvailable()
        : state === "clears"
        ? checkedAgain
          ? eth
            ? ethAvailable(AVAILABLE.fits)
            : AVAILABLE.fits
          : 0n
        : eth
        ? ethAvailable(AVAILABLE[state])
        : AVAILABLE[state],
    txAmountCapAtomic: eth ? ETH_ROW_CAP : DEMO_TX_AMOUNT_CAP,
  })
}

const storeNow = () => Date.now() + (checkedAgain && capacityState() === "clears" ? 1_000 : 0)

const stores = new Map<string, PortalCapacityStore>()
const query = queries({ pace: createPace(), visible: memoryStore(true).readonly, now: Date.now })

export const depositCapacityStore: typeof actual.depositCapacityStore = (page, key) => {
  if (!captureDemo.active()) return actual.depositCapacityStore(page, key)
  const id = `${key.chainId}|${key.portal.toLowerCase()}|${key.token.toLowerCase()}`
  let store = stores.get(id)
  if (!store) {
    store = createPortalCapacityStore(key, { read, now: storeNow, query })
    stores.set(id, store)
  }
  return store
}

export const activeCapacityKey: typeof actual.activeCapacityKey = async (page, rowToken) => {
  if (!captureDemo.active()) return actual.activeCapacityKey(page, rowToken)
  if (investFixture() && rowToken?.toLowerCase() === WETH.toLowerCase())
    return portalCapacityKey({ chainId: DEMO_L1_CHAIN_ID, portal: ETH_PORTAL, token: WETH })
  return portalCapacityKey({
    chainId: DEMO_L1_CHAIN_ID,
    portal: DEMO_OXIDE_TUPLE.portal,
    token: DEMO_OXIDE_TUPLE.token,
  })
}
