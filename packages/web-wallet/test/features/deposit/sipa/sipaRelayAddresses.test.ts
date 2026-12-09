// @vitest-environment node
/**
 * A relay deployment's deposit addresses, over a fake L1 and L2: saved with no broadcast, the day's
 * unfunded one handed out again, and no more unpublished ones than a fresh device can find.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  decodeFunctionData,
  encodeFunctionResult,
  erc20Abi,
  getAddress,
  type Address,
  type Hex,
} from "viem"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { DepositSIPAFactoryAbi } from "@obsidion/l1-contracts/artifacts.js"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createSipaDeposits,
  fixed,
  loadRecords,
  memoryBackend,
  memoryStore,
  openDatabase,
  SELF_SLOTS,
  type IdentityView,
  type Service,
  type SipaKeys,
} from "@obsidion/front-core"
import { selfSipaNonce } from "@obsidion/sdk"
import { testPageChain } from "../../../support/pageChain"
import { createSipaAddresses } from "@obsidion/wallet-features/flows/deposit/sipaAddresses"
import { defaultConfig } from "../../../support/page"
import { testChain } from "../../../support/query"

const DAY_MS = 86_400_000
const FACTORY = "0x00000000000000000000000000000000000000f1" as Address
const IMPLEMENTATION = "0x00000000000000000000000000000000000000e1" as Address
const TOKEN = "0x00000000000000000000000000000000000000d1" as Address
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
  relay: {},
} as unknown as OxideEnvTuple

const KEYS = {
  msk: new Fr(7n),
  recipient: AztecAddress.fromStringUnsafe(`0x0a${"a1".repeat(31)}`),
  stealthKey: { scalar: 1n },
  recoveryAccount: "0x4444444444444444444444444444444444444444",
} as unknown as SipaKeys

/** The address the fake L1's factory predicts for the n-th slot it is asked about. */
const predicted = (n: number) => getAddress(`0x${(0xc0 + n).toString(16).padStart(40, "0")}`)

/** An L1 whose factory predicts a new address each time `next` moves on. */
function fakeL1() {
  const l1 = { next: 0 }
  const answer = ({ to, data }: { to: Address; data: Hex }): Hex => {
    if (to.toLowerCase() === FACTORY) {
      const { functionName } = decodeFunctionData({ abi: DepositSIPAFactoryAbi, data })
      const result = functionName === "IMPLEMENTATION" ? IMPLEMENTATION : predicted(l1.next)
      return encodeFunctionResult({ abi: DepositSIPAFactoryAbi, functionName, result } as never)
    }
    const { functionName } = decodeFunctionData({ abi: erc20Abi, data })
    const result = functionName === "symbol" ? "DAI" : 18
    return encodeFunctionResult({ abi: erc20Abi, functionName, result } as never)
  }
  type Call = { id: number; params: [{ to: Address; data: Hex }] }
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as Call | Call[]
      const reply = (r: Call) => ({ jsonrpc: "2.0", id: r.id, result: answer(r.params[0]) })
      return new Response(JSON.stringify(Array.isArray(body) ? body.map(reply) : reply(body)))
    }),
  )
  return l1
}

function relayAddresses(keys: Service<SipaKeys> = fixed("keys", KEYS)) {
  const l1 = fakeL1()
  const timestamp = BigInt((CHAIN_DAY * DAY_MS + 60_000) / 1000)
  const store = createSipaDeposits({
    db: openDatabase(memoryBackend()),
    account: true,
    now: () => Date.now(),
  })
  const wakeBroadcasts = vi.fn()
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
    keys,
    discovery: () => fixed("discovery", {} as never),
    identity: memoryStore<IdentityView>({
      value: { handle: "alice", address: KEYS.recipient.toString(), claimedAt: 1 },
      loaded: true,
      failed: false,
    }).readonly,
    railPending: memoryStore({ status: "pending", refreshing: false } as const).readonly,
    wakeBroadcasts,
    wake: async () => {},
  })
  /** The scan saw funds at `address` and owed its broadcast, which then `landed` or not. */
  const fund = async (address: Address, landed = true) => {
    await store.apply(address, { type: "observed", fields: { phase: "sweeping", amount: "5" } })
    await store.oweBroadcast(address, {
      kind: "deposit",
      source: { type: "slot" },
      fundedAt: Date.now(),
    })
    if (landed) await store.apply(address, { type: "broadcastLanded" })
    l1.next += 1
  }
  return { addresses, store, wakeBroadcasts, fund }
}

afterEach(() => vi.unstubAllGlobals())

describe("a relay deployment's deposit address", () => {
  it("is saved with its slot and no broadcast", async () => {
    const { addresses, store, wakeBroadcasts } = relayAddresses()

    const handed = await addresses.depositAddress("alice")

    expect(handed).toEqual({
      address: predicted(0),
      name: "alice",
      unpublished: true,
      source: "derived",
    })
    const [saved] = await loadRecords(store.view)
    expect(saved).toMatchObject({ slot: { day: CHAIN_DAY, nonce: selfSipaNonce(0) } })
    expect(saved!.broadcast).toBeUndefined()
    expect(wakeBroadcasts).not.toHaveBeenCalled()
  })

  it("is handed out again while nobody has funded it, to Receive's code too", async () => {
    const { addresses, store } = relayAddresses()
    const first = await addresses.depositAddress("alice")

    const again = await addresses.depositAddress("alice")
    const ready = await addresses.readyAddress(DAY_MS)

    expect(again).toEqual({ address: first.address, name: "alice", unpublished: true })
    expect(ready).toEqual({ address: first.address, day: CHAIN_DAY })
    expect(await loadRecords(store.view)).toHaveLength(1)
  })

  it("gives way to the next slot once it is funded", async () => {
    const { addresses, store, fund } = relayAddresses()
    const first = await addresses.depositAddress("alice")
    await fund(first.address)

    const next = await addresses.depositAddress("alice")

    expect(next.address).toBe(predicted(1))
    expect((await loadRecords(store.view)).map((r) => r.slot?.nonce).sort()).toEqual(
      [selfSipaNonce(0), selfSipaNonce(1)].sort(),
    )
  })

  it("is refused while the day's unpublished slots would pass a fresh device's window", async () => {
    const { addresses, fund } = relayAddresses()
    for (let slot = 0; slot < SELF_SLOTS.lookahead; slot++)
      await fund((await addresses.depositAddress("alice")).address, false)

    await expect(addresses.depositAddress("alice")).rejects.toMatchObject({
      code: "deposit.addressesPublishing",
    })
  })

  it("is not ready for Receive's code while the wallet is locked", async () => {
    const never = () => new Promise<never>(() => {})
    const { addresses } = relayAddresses({
      ...fixed("keys", KEYS),
      get: () => ({ status: "pending" }),
      ready: never,
    } as never)

    expect(await addresses.readyAddress(DAY_MS)).toBeNull()
  })
})
