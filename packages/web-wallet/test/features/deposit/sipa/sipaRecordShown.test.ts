// @vitest-environment node
/** Settings recovery's search for a pasted address of this account, over a fake L1 and L2. */
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createResolverWindow,
  createSipaDeposits,
  fixed,
  loadRecords,
  memoryBackend,
  memoryStore,
  openDatabase,
  SELF_SLOTS,
  selfDeployment,
  type IdentityView,
  windowKeys,
  type SipaKeys,
} from "@obsidion/front-core"
import { selfSipaNonce } from "@obsidion/sdk"
import { testPageChain } from "../../../support/pageChain"
import { fakeSipaFactoryL1 } from "../../../support/sipaFactoryL1"
import { createSipaAddresses } from "@obsidion/wallet-features/flows/deposit/sipaAddresses"
import { defaultConfig } from "../../../support/page"
import { testChain } from "../../../support/query"

const DAY_MS = 86_400_000
const FACTORY = "0x00000000000000000000000000000000000000f1" as Address
const IMPLEMENTATION = "0x00000000000000000000000000000000000000e1" as Address
const TOKEN = "0x00000000000000000000000000000000000000d1" as Address
const RECOVERY = "0x4444444444444444444444444444444444444444" as Address
const CHAIN_DAY = 20_400

const TUPLE = {
  rollupVersion: "7",
  portal: "0x00000000000000000000000000000000000000a0",
  depositSIPAFactory: FACTORY,
  forwardingTable: "0x00000000000000000000000000000000000000fb",
  accountFactory: "0x00000000000000000000000000000000000000ac",
  sipaRecoveryProtocol: "account",
  token: TOKEN,
  l2Token: `0x${"0c".repeat(32)}`,
  deployedAt: new Date((CHAIN_DAY - 1) * DAY_MS).toISOString(),
} as OxideEnvTuple

const KEYS = {
  msk: new Fr(7n),
  recipient: AztecAddress.fromStringUnsafe(`0x0a${"a1".repeat(31)}`),
  stealthKey: { scalar: 1n },
  recoveryAccount: RECOVERY,
} as unknown as SipaKeys

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("recordShown", () => {
  it("finds an address shown on today's chain day while the device clock is still on yesterday", async () => {
    const deployment = selfDeployment(TUPLE, IMPLEMENTATION, RECOVERY, [])!
    const shown = (
      await createResolverWindow(SELF_SLOTS)(windowKeys(KEYS), [deployment], [], CHAIN_DAY * DAY_MS)
    ).find((c) => c.day === CHAIN_DAY && c.nonce === selfSipaNonce(0))!
    fakeSipaFactoryL1([FACTORY], IMPLEMENTATION, shown.sipaAddress)
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(CHAIN_DAY * DAY_MS - 60_000)
    const timestamp = BigInt((CHAIN_DAY * DAY_MS + 60_000) / 1000)
    const store = createSipaDeposits({
      db: openDatabase(memoryBackend()),
      account: true,
      now: () => Date.now(),
    })
    const addresses = createSipaAddresses({
      page: {
        config: defaultConfig,
        chain: testPageChain(defaultConfig, testChain(), { tuple: TUPLE }),
        now: () => Date.now(),
      },
      store,
      wallet: fixed("wallet", {
        node: { getBlock: async () => ({ header: { globalVariables: { timestamp } } }) },
        networkId: "0xnet",
        getPrivateEvents: async () => [],
      } as never),
      keys: fixed("keys", KEYS),
      discovery: () => fixed("discovery", {} as never),
      identity: memoryStore<IdentityView>({ value: null, loaded: true, failed: false }).readonly,
      railPending: memoryStore({ status: "pending", refreshing: false } as const).readonly,
      wakeBroadcasts: () => {},
      wake: async () => {},
    })

    expect(await addresses.recordShown(shown.sipaAddress)).toBe(true)
    expect((await loadRecords(store.view)).map((r) => r.slot)).toEqual([
      { day: CHAIN_DAY, nonce: selfSipaNonce(0) },
    ])
  })
})
