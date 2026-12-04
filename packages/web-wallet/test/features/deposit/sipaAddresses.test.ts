// @vitest-environment node
/** A deposit address hand-out: a pooled address first, else a fresh derivation within its limit. */
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createSipaDeposits,
  encodeRecord,
  fixed,
  memoryBackend,
  memoryStore,
  openDatabase,
  type SipaBroadcast,
  type SipaDeposit,
  type VerifiedAuthorization,
} from "@obsidion/front-core"
import {
  createSipaAddresses,
  sipaPoolDeployment,
} from "@obsidion/wallet-features/flows/deposit/sipaAddresses"
import { selectVerifiedReady } from "@obsidion/wallet-features/flows/deposit/verifiedReady"
import { defaultConfig, testPage } from "../../support/page"

const NODE_DOWN = new Error("node down")

const ACCOUNT = `0x${"a1".repeat(32)}`
const TUPLE = {
  rollupVersion: "7",
  portal: "0x00000000000000000000000000000000000000a0",
  forwardingTable: "0x00000000000000000000000000000000000000fb",
} as OxideEnvTuple

const VERIFIED_SET = {
  rollupVersion: "7",
  portal: "0x00000000000000000000000000000000000000a9",
  forwardingTable: "0x00000000000000000000000000000000000000f9",
} as OxideEnvTuple

const record = (address: string, broadcast?: SipaBroadcast): SipaDeposit => ({
  sipaAddress: address as Address,
  recipientL2Address: ACCOUNT,
  messageSecret: "0x1",
  recipientHash: "0x2",
  recoveryAddress: "",
  l1ChainId: 31337,
  networkId: "0xnet",
  amount: "0",
  tokenSymbol: "DAI",
  phase: "broadcast",
  startTime: 1,
  slot: {
    day: Math.floor(Date.now() / 86_400_000),
    nonce: 1,
    deployment: sipaPoolDeployment(TUPLE),
  },
  ...(broadcast && { broadcast }),
})

const DAY_MS = 86_400_000

/**
 * A verified pool address at its step, `ready` once a broadcast of its authorization landed, whose
 * authorization ends in `days`.
 */
const verified = (address: string, step: "publishing" | "ready", days = 1): SipaDeposit => {
  const authorization: VerifiedAuthorization = {
    operationId: `authorize_${address}`,
    deadline: Math.floor((Date.now() + days * DAY_MS) / 1000),
    maxAmount: "1000",
    authorized: true,
    log: { operationId: `log_${address}`, ...(step === "ready" && { landed: true as const }) },
  }
  const { slot } = record(address)
  return {
    ...record(address),
    slot: { ...slot!, deployment: sipaPoolDeployment(VERIFIED_SET) },
    verified: { authorizations: [authorization] },
  }
}

const pooled = (address: string, state: SipaBroadcast["state"]) =>
  record(address, { kind: "pool", source: { type: "slot" }, state, createdAt: 1, failures: 0 })

const shown = (address: string) =>
  record(address, {
    kind: "deposit",
    source: { type: "slot" },
    state: "queued",
    createdAt: 1,
    shownAt: 1,
    failures: 0,
  })

/** The account's addresses over `records`; the first L2 read of a derivation fails. */
async function addressesOver(records: SipaDeposit[], tuple: OxideEnvTuple = TUPLE) {
  const backend = memoryBackend()
  // Saved by this version: no migration runs over it.
  await backend.apply([
    ...records.map((r): [string, string] => [
      `acct/sipaDeposits/${r.sipaAddress}`,
      encodeRecord(r),
    ]),
    ["acct/meta/sipaDeposits", "3"],
  ])
  const store = createSipaDeposits({
    db: openDatabase(backend),
    account: true,
    now: () => Date.now(),
  })
  const getBlock = vi.fn(async () => {
    throw NODE_DOWN
  })
  const wake = vi.fn(async () => {})
  const addresses = createSipaAddresses({
    page: testPage(undefined, defaultConfig, { tuple }),
    store,
    wallet: fixed("wallet", { node: { getBlock }, networkId: "0xnet" } as never),
    keys: fixed("keys", { recipient: { toString: () => ACCOUNT } } as never),
    discovery: () => fixed("discovery", {} as never),
    identity: memoryStore({
      value: { handle: "alice", address: ACCOUNT, claimedAt: 1 },
      loaded: true,
      failed: false,
    }).readonly,
    railPending: memoryStore({ status: "pending", refreshing: false } as const).readonly,
    wakeBroadcasts: () => {},
    wake,
    verified: { set: async () => VERIFIED_SET, authorizable: async () => true, wake: () => {} },
  })
  return { addresses, getBlock, wake, store }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe("depositAddress", () => {
  it("hands out a landed pooled address under the deployment's ENS name, and wakes the pool", async () => {
    const address = "0x00000000000000000000000000000000000000c1"
    const { addresses, getBlock, wake } = await addressesOver([pooled(address, "landed")], {
      ...TUPLE,
      ensDomain: "oxide.eth",
    })

    const handed = await addresses.depositAddress("alice")

    expect(handed).toEqual({
      address: "0x00000000000000000000000000000000000000C1",
      name: "alice.oxide.eth",
      source: "pool",
    })
    expect(wake).toHaveBeenCalledWith(addresses.pool)
    expect(getBlock).not.toHaveBeenCalled()
  })

  it("hands out a pool fill still proving, with the publish it waits on", async () => {
    const address = "0x00000000000000000000000000000000000000c2"
    const { addresses, getBlock } = await addressesOver([pooled(address, "proving")])

    const handed = await addresses.depositAddress("alice")

    expect(handed).toMatchObject({ name: "alice", source: "filling" })
    expect(handed.address.toLowerCase()).toBe(address)
    expect(handed.publish).toBeTypeOf("function")
    expect(getBlock).not.toHaveBeenCalled()
  })

  it("refuses a fresh derivation while the publishing limit is reached", async () => {
    const { addresses, getBlock } = await addressesOver([
      shown("0x00000000000000000000000000000000000000d1"),
      shown("0x00000000000000000000000000000000000000d2"),
    ])

    await expect(addresses.depositAddress("alice", { publishingLimit: 2 })).rejects.toMatchObject({
      code: "deposit.addressesPublishing",
    })
    expect(getBlock).not.toHaveBeenCalled()
  })

  describe("on the verified rail", () => {
    const first = "0x00000000000000000000000000000000000000e1"
    const next = "0x00000000000000000000000000000000000000e4"
    const open = async (addresses: Awaited<ReturnType<typeof addressesOver>>["addresses"]) =>
      (await addresses.depositAddress("alice", { rail: "verified" }))?.address.toLowerCase()
    /** What the screen reads for the rail, which must name the address the hand-out gives. */
    const screen = (store: Awaited<ReturnType<typeof addressesOver>>["store"]) =>
      selectVerifiedReady(store.view.get(), ACCOUNT, VERIFIED_SET, Date.now())

    it("hands out only an address that takes deposits, and the same one again at once, taking nothing from the pool", async () => {
      const { addresses, getBlock, store } = await addressesOver([
        verified("0x00000000000000000000000000000000000000e2", "publishing"),
        pooled("0x00000000000000000000000000000000000000e3", "landed"),
        verified(first, "ready"),
        { ...verified(next, "ready"), startTime: 2 },
      ])

      const handed = await addresses.depositAddress("alice", { rail: "verified" })

      expect(handed).toMatchObject({ name: "alice", source: "pool" })
      expect(handed?.address.toLowerCase()).toBe(first)
      expect(await open(addresses)).toBe(first)
      expect(screen(store)).toMatchObject({ kind: "ready", address: first })
      const pool = store.view.get().records.find((r) => r.sipaAddress === next)
      expect(pool?.verified?.shownAt).toBeUndefined()
      expect(getBlock).not.toHaveBeenCalled()
    })

    it("hands out the pool's next address once funds are seen on the one shown", async () => {
      vi.useFakeTimers({ toFake: ["Date"] })
      const { addresses, store } = await addressesOver([
        verified(first, "ready"),
        { ...verified(next, "ready"), startTime: 2 },
      ])
      expect(await open(addresses)).toBe(first)
      expect(await open(addresses)).toBe(first)

      vi.setSystemTime(Date.now() + 60_000)
      await store.apply(first, { type: "observed", fields: { amount: "5" } })

      expect(screen(store)).toMatchObject({ kind: "ready", address: next })
      expect(await open(addresses)).toBe(next)
      expect(await open(addresses)).toBe(next)
    })

    it("shows a handed-out address no more once its authorization ends", async () => {
      vi.useFakeTimers({ toFake: ["Date"] })
      const { addresses, store } = await addressesOver([
        verified(first, "ready", 1),
        { ...verified(next, "ready", 5), startTime: 2 },
      ])
      expect(await open(addresses)).toBe(first)
      expect(await open(addresses)).toBe(first)

      vi.setSystemTime(Date.now() + 2 * DAY_MS)

      expect(screen(store)).toMatchObject({ kind: "ready", address: next })
      expect(await open(addresses)).toBe(next)
    })
  })

  it("derives a fresh address below the limit, and reports the derivation's failure", async () => {
    const { addresses, getBlock } = await addressesOver([
      shown("0x00000000000000000000000000000000000000d3"),
    ])
    const onStage = vi.fn()

    await expect(addresses.depositAddress("alice", { publishingLimit: 2, onStage })).rejects.toBe(
      NODE_DOWN,
    )
    expect(onStage).toHaveBeenCalledWith("resolving")
    expect(getBlock).toHaveBeenCalledOnce()
  })
})
