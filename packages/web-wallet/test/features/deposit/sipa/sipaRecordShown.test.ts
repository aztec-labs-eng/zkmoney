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
  RESOLVER_SLOTS,
  SELF_SLOTS,
  selfDeployment,
  type IdentityView,
  type ResolverDeployment,
  windowKeys,
  type SipaKeys,
} from "@obsidion/front-core"
import { secp256k1 } from "@noble/curves/secp256k1"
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

/** The account's addresses on a fake L2 whose head is `timestamp`, with `deployments` the resolver's. */
function sipaAddresses(
  timestamp: bigint,
  deployments: () => Promise<ResolverDeployment[]> = async () => [],
) {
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
    deployments: () => ({ read: deployments } as never),
    identity: memoryStore<IdentityView>({ value: null, loaded: true, failed: false }).readonly,
    railPending: memoryStore({ status: "pending", refreshing: false } as const).readonly,
    wakeBroadcasts: () => {},
    wake: async () => {},
  })
  return { store, addresses }
}

describe("recordShown", () => {
  const resolverKey = secp256k1.ProjectivePoint.BASE.multiply(5n).toAffine()
  const current: ResolverDeployment = {
    ...selfDeployment(TUPLE, IMPLEMENTATION, RECOVERY, [
      { address: TOKEN, symbol: "DAI", decimals: 18 },
    ])!,
    resolverPublicKey: { x: resolverKey.x, y: resolverKey.y },
  }
  const earlier: ResolverDeployment = {
    ...current,
    sipaFactory: "0x00000000000000000000000000000000000000f0",
    forwardingTable: "0x00000000000000000000000000000000000000fa",
    implementation: "0x00000000000000000000000000000000000000e0",
  }
  const HEAD = BigInt((CHAIN_DAY * DAY_MS + 60_000) / 1000)

  it("finds an address shown on today's chain day while the device clock is still on yesterday", async () => {
    const deployment = selfDeployment(TUPLE, IMPLEMENTATION, RECOVERY, [])!
    const shown = (
      await createResolverWindow(SELF_SLOTS)(windowKeys(KEYS), [deployment], [], CHAIN_DAY * DAY_MS)
    ).find((c) => c.day === CHAIN_DAY && c.nonce === selfSipaNonce(0))!
    fakeSipaFactoryL1([FACTORY], IMPLEMENTATION, shown.sipaAddress)
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(CHAIN_DAY * DAY_MS - 60_000)
    const { store, addresses } = sipaAddresses(BigInt((CHAIN_DAY * DAY_MS + 60_000) / 1000))

    expect(await addresses.recordShown(shown.sipaAddress)).toBe(true)
    expect((await loadRecords(store.view)).map((r) => r.slot)).toEqual([
      { day: CHAIN_DAY, nonce: selfSipaNonce(0) },
    ])
  })

  it("finds a name payment to an address the resolver handed out on a set the deployment replaced", async () => {
    const paid = (
      await createResolverWindow(RESOLVER_SLOTS)(
        windowKeys(KEYS),
        [earlier],
        [],
        CHAIN_DAY * DAY_MS,
      )
    ).find((c) => c.day === CHAIN_DAY - 1 && c.nonce === 2)!
    fakeSipaFactoryL1([FACTORY], IMPLEMENTATION, paid.sipaAddress)
    const { store, addresses } = sipaAddresses(HEAD, async () => [current, earlier])

    expect(await addresses.recordShown(paid.sipaAddress)).toBe(true)
    const [record] = await loadRecords(store.view)
    expect(record).toMatchObject({
      sipaAddress: paid.sipaAddress,
      messageSecret: paid.messageSecret,
      recipientHash: paid.recipientHash,
      origin: { sipaFactory: earlier.sipaFactory, forwardingTable: earlier.forwardingTable },
      broadcast: { kind: "deposit", state: "queued" },
    })
  })

  it("answers false and records nothing for an address on none of the account's sets", async () => {
    const foreign = "0x00000000000000000000000000000000000000bb" as Address
    fakeSipaFactoryL1([FACTORY], IMPLEMENTATION, foreign)
    const { store, addresses } = sipaAddresses(HEAD, async () => [current, earlier])

    expect(await addresses.recordShown(foreign)).toBe(false)
    expect(await loadRecords(store.view)).toEqual([])
  })

  it("fails, recording nothing, when the resolver's sets cannot be read", async () => {
    const foreign = "0x00000000000000000000000000000000000000bb" as Address
    fakeSipaFactoryL1([FACTORY], IMPLEMENTATION, foreign)
    const rpcDown = new Error("rpc down")
    const { store, addresses } = sipaAddresses(HEAD, async () => {
      throw rpcDown
    })

    await expect(addresses.recordShown(foreign)).rejects.toBe(rpcDown)
    expect(await loadRecords(store.view)).toEqual([])
  })
})
