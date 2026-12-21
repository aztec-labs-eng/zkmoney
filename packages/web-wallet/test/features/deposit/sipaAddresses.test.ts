// @vitest-environment node
/**
 * A deposit address hand-out: a pooled address first, else a fresh derivation within its limit.
 * And the verified pool's fill, which only `verifiedFill` runs.
 */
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
  type BridgeInRecord,
  type SipaBroadcast,
  type SipaDeposit,
  type VerifiedAuthorization,
  verifiedSipaSet,
} from "@obsidion/front-core"
import {
  createSipaAddresses,
  selectPaidAddresses,
  sipaPoolDeployment,
  verifiedFundedSince,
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

/** The verified factory on the same portal and table. */
const VERIFIED_SET = verifiedSipaSet(TUPLE, {
  sipaFactory: "0x00000000000000000000000000000000000000f5",
  depositImplementation: "0x00000000000000000000000000000000000000c5",
  forwardingTable: TUPLE.forwardingTable!,
})

const record = (address: string, broadcast?: SipaBroadcast): SipaDeposit => ({
  sipaAddress: address as Address,
  recipientL2Address: ACCOUNT,
  messageSecret: "0x1",
  recipientHash: "0x2",
  recoveryAddress: "",
  l1ChainId: 31337,
  networkId: "0xnet",
  amountAtomic: "0",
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

/**
 * The account's addresses over `records`, `paid` naming those this device sent funds to; the first
 * L2 read of a derivation fails.
 */
async function addressesOver(
  records: SipaDeposit[],
  tuple: OxideEnvTuple = TUPLE,
  paid: ReadonlySet<string> = new Set(),
) {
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
  const wallet = { node: { getBlock }, networkId: "0xnet" } as never
  const keys = { recipient: { toString: () => ACCOUNT } } as never
  const addresses = createSipaAddresses({
    page: testPage(undefined, defaultConfig, { tuple }),
    store,
    wallet: fixed("wallet", wallet),
    keys: fixed("keys", keys),
    discovery: () => fixed("discovery", {} as never),
    deployments: () => ({ read: async () => [] } as never),
    identity: memoryStore({
      value: { handle: "alice", address: ACCOUNT, claimedAt: 1 },
      loaded: true,
      failed: false,
    }).readonly,
    railPending: memoryStore({ status: "pending", refreshing: false } as const).readonly,
    wakeBroadcasts: () => {},
    wake,
    verified: { set: async () => VERIFIED_SET, paid: () => paid },
  })
  return { addresses, getBlock, wake, wallet, keys, store }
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
    type Over = Awaited<ReturnType<typeof addressesOver>>
    const view = async ({ addresses }: Over) =>
      (await addresses.depositAddress("alice", { rail: "verified" }))?.address.toLowerCase()
    /** What the screen reads for the rail once the fill is done, which names the hand-out's address. */
    const screen = ({ store }: Over) =>
      selectVerifiedReady(store.view.get(), ACCOUNT, VERIFIED_SET, Date.now(), {
        since: 0,
        run: { since: 0, state: "done" },
        standing: { kind: "valid" },
        operations: { records: [] },
        paid: new Set(),
      })

    it("hands out only an address that takes deposits, again at each view, and wakes nothing", async () => {
      const over = await addressesOver([
        verified("0x00000000000000000000000000000000000000e2", "publishing"),
        pooled("0x00000000000000000000000000000000000000e3", "landed"),
        verified(first, "ready"),
        { ...verified(next, "ready"), startTime: 2 },
      ])

      const handed = await over.addresses.depositAddress("alice", { rail: "verified" })

      expect(handed).toMatchObject({ name: "alice", source: "pool" })
      expect(handed?.address.toLowerCase()).toBe(first)
      expect(await view(over)).toBe(first)
      expect(screen(over)).toMatchObject({ kind: "ready", address: first })
      expect(over.wake).not.toHaveBeenCalled()
      expect(over.getBlock).not.toHaveBeenCalled()
    })

    it("hands out the pool's next address once funds reach the one shown", async () => {
      vi.useFakeTimers({ toFake: ["Date"] })
      const over = await addressesOver([
        verified(first, "ready"),
        { ...verified(next, "ready"), startTime: 2 },
      ])
      expect(await view(over)).toBe(first)

      vi.setSystemTime(Date.now() + 60_000)
      await over.store.apply(first, { type: "observed", fields: { amountAtomic: "5" } })

      expect(screen(over)).toMatchObject({ kind: "ready", address: next })
      expect(await view(over)).toBe(next)
      expect(await view(over)).toBe(next)
    })

    it("offers a handed-out address no more once its authorization ends, then none", async () => {
      vi.useFakeTimers({ toFake: ["Date"] })
      const over = await addressesOver([
        verified(first, "ready", 1),
        { ...verified(next, "ready", 3), startTime: 2 },
      ])
      expect(await view(over)).toBe(first)

      vi.setSystemTime(Date.now() + 2 * DAY_MS)
      expect(screen(over)).toMatchObject({ kind: "ready", address: next })
      expect(await view(over)).toBe(next)

      vi.setSystemTime(Date.now() + 2 * DAY_MS)
      expect(screen(over)).toEqual({ kind: "none" })
      expect(await view(over)).toBeUndefined()
    })

    it("shows a handed-out address again while a broadcast of its authorization is publishing", async () => {
      const publishing = verified(first, "publishing")
      const over = await addressesOver([
        { ...publishing, verified: { ...publishing.verified!, shownAt: 1 } },
        { ...verified(next, "ready"), startTime: 2 },
      ])

      expect(await view(over)).toBe(first)
    })

    /** `first`, handed out before, with `fields`. */
    const shownFirst = (fields: Partial<SipaDeposit> = {}) => {
      const record = verified(first, "ready")
      return { ...record, ...fields, verified: { ...record.verified!, shownAt: 1 } }
    }
    /** A bridge-in to `first`, its call sent unless it failed before one. */
    const bridgeIn = (status: BridgeInRecord["status"], sent = true) =>
      ({
        recipient: first,
        status,
        ...(sent && { originTxHash: "0x01" }),
      } as unknown as BridgeInRecord)
    const NONE = { records: [] }
    const hold = { records: [{ id: "send", address: first, at: 1 }] } as const

    it.each([
      ["a saved hold", selectPaidAddresses(hold, NONE), {}],
      ["a bridge-in", selectPaidAddresses(NONE, { records: [bridgeIn("pending")] }), {}],
      [
        "a failed bridge-in's call",
        selectPaidAddresses(NONE, { records: [bridgeIn("failed")] }),
        {},
      ],
      ["a send's hash", new Set<string>(), { fundingTxHash: "0x02" as const }],
    ])(
      "hands out the pool's next address once %s pays the one shown, before a scan sees funds",
      async (_, paid, fields) => {
        const over = await addressesOver(
          [shownFirst(fields), { ...verified(next, "ready"), startTime: 2 }],
          TUPLE,
          paid,
        )

        expect(await view(over)).toBe(next)
      },
    )

    it("shows the address again past a bridge-in that failed before its call", async () => {
      const paid = selectPaidAddresses(NONE, { records: [bridgeIn("failed", false)] })
      const over = await addressesOver(
        [shownFirst(), { ...verified(next, "ready"), startTime: 2 }],
        TUPLE,
        paid,
      )

      expect(await view(over)).toBe(first)
    })
  })

  it("hands neither rail's pooled address out on the other", async () => {
    const onVerified = await addressesOver([
      verified("0x00000000000000000000000000000000000000f1", "ready"),
    ])
    // The main rail finds no pooled address, so it derives, and the node is down.
    await expect(onVerified.addresses.depositAddress("alice")).rejects.toBe(NODE_DOWN)
    expect(onVerified.getBlock).toHaveBeenCalledOnce()

    const onMain = await addressesOver([
      pooled("0x00000000000000000000000000000000000000f2", "landed"),
    ])
    expect(await onMain.addresses.depositAddress("alice", { rail: "verified" })).toBeNull()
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

describe("fillVerified", () => {
  it("fills the verified pool as it stood at `since`: an address handed out after it holds its place until funded", async () => {
    const address = "0x00000000000000000000000000000000000000e4"
    const { addresses, wallet, keys, store } = await addressesOver([verified(address, "ready")])
    const since = Date.now()
    expect(await addresses.depositAddress("alice", { rail: "verified" })).not.toBeNull()

    await expect(addresses.fillVerified(wallet, keys, since)).resolves.toBeUndefined()
    expect(verifiedFundedSince(store.view.get().records)).toBeUndefined()
    // Funded, it gives up its place: the pool is empty, so a fill derives, and the node is down.
    await store.apply(address, { type: "observed", fields: { amount: "1", tokenDecimals: 18 } })
    const funded = verifiedFundedSince(store.view.get().records)
    expect(funded).toBeDefined()
    await expect(addresses.fillVerified(wallet, keys, funded ?? since)).rejects.toBe(NODE_DOWN)
  })
})
