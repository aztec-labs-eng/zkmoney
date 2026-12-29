// @vitest-environment node
/** Settings recovery's search for a pasted address of this account, over a fake L1 and L2. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { decodeFunctionData, encodeFunctionResult, erc20Abi, type Address, type Hex } from "viem"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { DepositSIPAFactoryAbi } from "@obsidion/l1-contracts/artifacts.js"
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

/** An L1 whose factory predicts `predicted` for every SIPA. */
function fakeL1(predicted: Address) {
  const answer = ({ to, data }: { to: Address; data: Hex }): Hex => {
    if (to.toLowerCase() === FACTORY) {
      const { functionName } = decodeFunctionData({ abi: DepositSIPAFactoryAbi, data })
      const result = functionName === "IMPLEMENTATION" ? IMPLEMENTATION : predicted
      return encodeFunctionResult({ abi: DepositSIPAFactoryAbi, functionName, result } as never)
    }
    const { functionName } = decodeFunctionData({ abi: erc20Abi, data })
    const result = functionName === "symbol" ? "DAI" : 18
    return encodeFunctionResult({ abi: erc20Abi, functionName, result } as never)
  }
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as
        | { id: number; params: [{ to: Address; data: Hex }] }
        | { id: number; params: [{ to: Address; data: Hex }] }[]
      const reply = (r: { id: number; params: [{ to: Address; data: Hex }] }) => ({
        jsonrpc: "2.0",
        id: r.id,
        result: answer(r.params[0]),
      })
      return new Response(JSON.stringify(Array.isArray(body) ? body.map(reply) : reply(body)))
    }),
  )
}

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

// The resolver window reads every nonce up to the per-day bound, so a case derives thousands.
describe("recordShown", { timeout: 30_000 }, () => {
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
    fakeL1(shown.sipaAddress)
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
    fakeL1(paid.sipaAddress)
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

  // Nonce 59 is the last a first band leaves to this search, so the count it reports starts at 0.
  it.each([15, 59])("finds a quiet day's lone name payment at nonce %i", async (nonce) => {
    const paid = (
      await createResolverWindow(RESOLVER_SLOTS)(
        windowKeys(KEYS),
        [current],
        [],
        CHAIN_DAY * DAY_MS,
      )
    ).find((c) => c.day === CHAIN_DAY && c.nonce === nonce)!
    fakeL1(paid.sipaAddress)
    const { store, addresses } = sipaAddresses(HEAD, async () => [current, earlier])

    expect(await addresses.recordShown(paid.sipaAddress)).toBe(true)
    expect((await loadRecords(store.view)).map((r) => r.sipaAddress)).toEqual([paid.sipaAddress])
  })

  it("answers false and records nothing for an address on none of the account's sets", async () => {
    const foreign = "0x00000000000000000000000000000000000000bb" as Address
    fakeL1(foreign)
    const { store, addresses } = sipaAddresses(HEAD, async () => [current, earlier])

    expect(await addresses.recordShown(foreign)).toBe(false)
    expect(await loadRecords(store.view)).toEqual([])
  })

  it("fails, recording nothing, when the resolver's sets cannot be read", async () => {
    const foreign = "0x00000000000000000000000000000000000000bb" as Address
    fakeL1(foreign)
    const rpcDown = new Error("rpc down")
    const { store, addresses } = sipaAddresses(HEAD, async () => {
      throw rpcDown
    })

    await expect(addresses.recordShown(foreign)).rejects.toBe(rpcDown)
    expect(await loadRecords(store.view)).toEqual([])
  })
})

describe("searchResolverShown", () => {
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
  /** The address the resolver hands out on `deployment` at chain day `day` and daily nonce `nonce`. */
  const handedOut = async (day: number, nonce: number, deployment = current) => {
    const slots = { ...RESOLVER_SLOTS, nonce: (slot: number) => nonce + slot, lookahead: 1 }
    const window = await createResolverWindow(slots)(
      windowKeys(KEYS),
      [deployment],
      [],
      CHAIN_DAY * DAY_MS,
    )
    return window.find((c) => c.day === day)!
  }

  it("records a name payment past the window on a set the deployment replaced", async () => {
    const paid = await handedOut(CHAIN_DAY - 1, 60, earlier)
    fakeL1(paid.sipaAddress)
    const { store, addresses } = sipaAddresses(HEAD, async () => [earlier, current])

    expect(await addresses.searchResolverShown(paid.sipaAddress, 0)).toBeUndefined()
    expect(await loadRecords(store.view)).toEqual([
      expect.objectContaining({
        sipaAddress: paid.sipaAddress,
        origin: expect.objectContaining({
          sipaFactory: earlier.sipaFactory,
          forwardingTable: earlier.forwardingTable,
        }),
      }),
    ])
  })

  it("starts past the nonces recordShown reads, and records nonce 60 in the first band", async () => {
    const paid = await handedOut(CHAIN_DAY, 60)
    fakeL1(paid.sipaAddress)
    const { store, addresses } = sipaAddresses(HEAD, async () => [current])

    expect(await addresses.searchResolverShown(paid.sipaAddress, 0)).toBeUndefined()
    expect(await loadRecords(store.view)).toEqual([
      expect.objectContaining({
        sipaAddress: paid.sipaAddress,
        messageSecret: paid.messageSecret,
        recipientHash: paid.recipientHash,
        broadcast: expect.objectContaining({ kind: "deposit", state: "queued" }),
      }),
    ])
  })

  it("records a name payment at daily nonce 999,990 from the band that reaches it", async () => {
    const paid = await handedOut(CHAIN_DAY - 1, 999_990)
    fakeL1(paid.sipaAddress)
    const { store, addresses } = sipaAddresses(HEAD, async () => [current])

    expect(await addresses.searchResolverShown(paid.sipaAddress, 999_985)).toBeUndefined()
    expect((await loadRecords(store.view)).map((r) => r.sipaAddress)).toEqual([paid.sipaAddress])
  })

  // One whole band: about a minute of derivation.
  it(
    "reports how many addresses of each day it has covered from nonce 0",
    { timeout: 180_000 },
    async () => {
      const foreign = "0x00000000000000000000000000000000000000bb" as Address
      fakeL1(foreign)
      const { store, addresses } = sipaAddresses(HEAD, async () => [current])

      // Nonces 0 to 59 are recordShown's, then the 9,216 of each of the deployment's 2 days that fit
      // one band.
      expect(await addresses.searchResolverShown(foreign, 0)).toBe(9_276)
      expect(await loadRecords(store.view)).toEqual([])
    },
  )

  it("records nothing, and has no band left, past the last nonce", async () => {
    const foreign = "0x00000000000000000000000000000000000000bb" as Address
    fakeL1(foreign)
    const { store, addresses } = sipaAddresses(HEAD, async () => [current])

    expect(await addresses.searchResolverShown(foreign, 999_995)).toBeUndefined()
    expect(await loadRecords(store.view)).toEqual([])
  })

  it("fails, recording nothing, when the resolver's sets cannot be read", async () => {
    const foreign = "0x00000000000000000000000000000000000000bb" as Address
    fakeL1(foreign)
    const rpcDown = new Error("rpc down")
    const { store, addresses } = sipaAddresses(HEAD, async () => {
      throw rpcDown
    })

    await expect(addresses.searchResolverShown(foreign, 0)).rejects.toBe(rpcDown)
    expect(await loadRecords(store.view)).toEqual([])
  })
})
