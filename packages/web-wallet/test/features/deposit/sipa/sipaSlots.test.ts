// @vitest-environment node
/** Which self-derived addresses a view may take, and which slot the next derivation uses. */
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { createPace } from "@obsidion/core/cadence"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createSipaDeposits,
  deriveSelfSipaKey,
  fixed,
  loadRecords,
  memoryBackend,
  memoryStore,
  openDatabase,
  SELF_SLOTS,
  startRuntime,
  type IdentityView,
  type SipaDeposit,
  type SipaKeys,
  verifiedSipaSet,
} from "@obsidion/front-core"
import { deriveSelfSipaSecret, selfSipaNonce } from "@obsidion/sdk"
import {
  createSipaAddresses,
  inSipaPool,
  nextSipaSlot,
  sipaPoolDeployment,
  unpublishedSlots,
} from "@obsidion/wallet-features/flows/deposit/sipaAddresses"
import { defaultConfig } from "../../../support/page"
import { testPageChain } from "../../../support/pageChain"
import { answered, testChain } from "../../../support/query"
import { fakeSipaFactoryL1 } from "../../../support/sipaFactoryL1"

const MAX_NONCE = 1_000_000
const nonceOf = (slot: number) => MAX_NONCE - 1 - slot
const USER = "0x0a"
const TUPLE = {
  rollupVersion: "7",
  portal: "0x00000000000000000000000000000000000000a0",
  forwardingTable: "0x00000000000000000000000000000000000000fb",
} as OxideEnvTuple

const record = (over: Partial<SipaDeposit> = {}): SipaDeposit =>
  ({
    sipaAddress: "0x00000000000000000000000000000000000000c1",
    recipientL2Address: USER,
    phase: "resolved",
    amountAtomic: "0",
    ...over,
  } as SipaDeposit)

describe("nextSipaSlot", () => {
  it("takes the slot past the highest one this account recorded today, or the chain floor", () => {
    const records = [
      record({ slot: { day: 5, nonce: nonceOf(2) } }),
      record({ slot: { day: 5, nonce: nonceOf(0) } }),
      record({ slot: { day: 4, nonce: nonceOf(9) } }),
      record({ recipientL2Address: "0x0b", slot: { day: 5, nonce: nonceOf(7) } }),
    ]
    expect(nextSipaSlot(records, USER, 5, 0)).toBe(3)
    expect(nextSipaSlot(records, USER, 5, 6)).toBe(6)
    expect(nextSipaSlot(records, USER, 6, 0)).toBe(0)
  })
})

describe("inSipaPool", () => {
  const pooled = (over: Partial<SipaDeposit> = {}) =>
    record({
      slot: { day: 10, nonce: 1, deployment: sipaPoolDeployment(TUPLE) },
      broadcast: {
        kind: "pool",
        source: { type: "slot" },
        state: "landed",
        createdAt: 1,
        failures: 0,
      },
      ...over,
    })

  it("holds an unshown pool broadcast of this account, deployment and factory, newer than the oldest day", () => {
    expect(inSipaPool(pooled(), USER, TUPLE, 9)).toBe(true)
    expect(inSipaPool(pooled(), USER, TUPLE, 10)).toBe(false)
    expect(inSipaPool(pooled(), "0x0b", TUPLE, 9)).toBe(false)
    expect(
      inSipaPool(pooled({ slot: { day: 10, nonce: 1, deployment: "1:0x1" } }), USER, TUPLE, 9),
    ).toBe(false)
    const shown = pooled().broadcast!
    expect(
      inSipaPool(pooled({ broadcast: { ...shown, kind: "deposit", shownAt: 2 } }), USER, TUPLE, 9),
    ).toBe(false)
    // A replaced factory can share the current one's portal and table.
    const sipaFactory = "0x00000000000000000000000000000000000000f1"
    const origin = { sipaFactory, forwardingTable: TUPLE.forwardingTable } as SipaDeposit["origin"]
    const on = (factory: string) =>
      inSipaPool(pooled({ origin }), USER, { ...TUPLE, sipaFactory: factory }, 9)
    expect(on(sipaFactory)).toBe(true)
    expect(on("0x00000000000000000000000000000000000000f2")).toBe(false)
  })
})

describe("the unpublished slot cap", () => {
  const today = Math.floor(Date.now() / 86_400_000)
  /** An own slot shown and paid whose broadcast has not landed: no publishing limit counts it. */
  const unpublished = (n: number, over: Partial<SipaDeposit> = {}) =>
    record({
      sipaAddress: `0x${n.toString(16).padStart(40, "0")}`,
      networkId: "0xnet",
      l1ChainId: 31337,
      slot: { day: today, nonce: nonceOf(n) },
      broadcast: {
        kind: "deposit",
        source: { type: "slot" },
        state: "queued",
        createdAt: 1,
        fundedAt: 2,
        failures: 0,
      },
      ...over,
    })

  it("counts this account's slots of the window's days whose broadcast has not landed", () => {
    const landed = unpublished(1).broadcast!
    const records = [
      unpublished(1),
      unpublished(2, { broadcast: { ...landed, state: "landed" } }),
      unpublished(3, { recipientL2Address: "0x0b" }),
      unpublished(4, { slot: { day: today - 24, nonce: nonceOf(4) } }),
      unpublished(5, { slot: { day: today - 23, nonce: nonceOf(5) } }),
      // An ETH-only own slot, or an abandoned pool fill, owes nothing.
      unpublished(6, { broadcast: undefined }),
    ]
    expect(unpublishedSlots(records, USER, Date.now())).toBe(2)
  })

  it(`refuses a new address while ${SELF_SLOTS.lookahead} slots are unpublished`, async () => {
    const store = createSipaDeposits({
      db: openDatabase(memoryBackend()),
      account: true,
      now: () => Date.now(),
    })
    // The derivation's first L2 read: past the cap, the derivation is under way.
    const getBlock = vi.fn(() => new Promise<never>(() => {}))
    const addresses = createSipaAddresses({
      page: {
        config: defaultConfig,
        chain: { oxideTuple: answered(TUPLE) },
        now: () => Date.now(),
      } as never,
      store,
      wallet: fixed("wallet", { node: { getBlock } } as never),
      keys: fixed("keys", { recipient: { toString: () => USER } } as never),
      discovery: () => fixed("discovery", {} as never),
      deployments: () => ({ read: async () => [] } as never),
      identity: memoryStore<IdentityView>({ value: null, loaded: true, failed: false }).readonly,
      railPending: memoryStore({ status: "pending", refreshing: false } as const).readonly,
      wakeBroadcasts: () => {},
      wake: async () => {},
    })
    for (let n = 1; n <= SELF_SLOTS.lookahead; n++) {
      const { sipaAddress, slot } = unpublished(n)
      const fields = { ...record({ sipaAddress, slot }), networkId: "0xnet", l1ChainId: 31337 }
      await store.apply(sipaAddress, { type: "derived", fields })
      await store.oweBroadcast(sipaAddress, {
        kind: "deposit",
        source: { type: "slot" },
        fundedAt: 2,
      })
    }
    await expect(addresses.depositAddress("alice")).rejects.toMatchObject({
      code: "deposit.addressesPublishing",
    })
    expect(getBlock).not.toHaveBeenCalled()

    await store.apply(unpublished(1).sipaAddress, { type: "broadcastLanded" })
    void addresses.depositAddress("alice")
    await vi.waitFor(() => expect(getBlock).toHaveBeenCalledOnce())
  })
})

describe("the slot floor after local data loss", () => {
  const DAY_MS = 86_400_000
  const today = Math.floor(Date.now() / DAY_MS)
  const IMPLEMENTATION = "0x00000000000000000000000000000000000000e1" as Address
  const DERIVED = "0x00000000000000000000000000000000000000c9" as Address
  const KEYS = {
    msk: new Fr(7n),
    recipient: AztecAddress.fromStringUnsafe(`0x0a${"a1".repeat(31)}`),
    stealthKey: { scalar: 1n },
    recoveryAccount: "0x4444444444444444444444444444444444444444",
  } as unknown as SipaKeys
  const PLAIN = {
    rollupVersion: "7",
    portal: `0x${"0c".repeat(20)}`,
    depositSIPAFactory: `0x${"f1".repeat(20)}`,
    forwardingTable: `0x${"fb".repeat(20)}`,
    accountFactory: "0x00000000000000000000000000000000000000ac",
    sipaRecoveryProtocol: "account",
    token: "0x00000000000000000000000000000000000000d1",
    l2Token: `0x${"0c".repeat(32)}`,
    deployedAt: new Date((today - 30) * DAY_MS).toISOString(),
  } as OxideEnvTuple
  // The verified factory sits on the same portal, table and token.
  const SETS = {
    plain: PLAIN,
    verified: verifiedSipaSet(PLAIN, {
      sipaFactory: `0x${"f2".repeat(20)}`,
      depositImplementation: IMPLEMENTATION,
      forwardingTable: PLAIN.forwardingTable!,
    }),
  }

  afterEach(() => vi.unstubAllGlobals())

  it.each([
    ["verified", "plain"],
    ["plain", "verified"],
  ] as const)(
    "a new %s address takes no slot the token's events show used, beside a full %s pool",
    async (fills, used) => {
      fakeSipaFactoryL1(
        [SETS.plain.depositSIPAFactory!, SETS.verified.depositSIPAFactory!] as Address[],
        IMPLEMENTATION,
        DERIVED,
      )
      const key = deriveSelfSipaKey(KEYS.msk)
      const event = (slot: number) => ({
        event: {
          shared_secret_salt: deriveSelfSipaSecret(key, today, selfSipaNonce(slot)).toBigInt(),
          resweepable: true,
          intent_hash_hi: 0n,
          intent_hash_lo: 0n,
        },
      })
      // Only the chain remembers today's first two slots, on the one token.
      const getPrivateEvents = async (_: unknown, filter: { contractAddress: AztecAddress }) =>
        filter.contractAddress.toString() === PLAIN.l2Token ? [event(0), event(1)] : []
      const store = createSipaDeposits({
        db: openDatabase(memoryBackend()),
        account: true,
        now: () => Date.now(),
      })
      // The other rail's pool is full, so only `fills` derives.
      const full = {
        ...record({ sipaAddress: "0x00000000000000000000000000000000000000b1" }),
        recipientL2Address: KEYS.recipient.toString(),
        networkId: "0xnet",
        l1ChainId: 31337,
        slot: { day: today - 1, nonce: 1, deployment: sipaPoolDeployment(SETS[used]) },
      }
      await store.apply(full.sipaAddress, {
        type: "derived",
        fields: used === "verified" ? { ...full, verified: { authorizations: [] } } : full,
      })
      if (used === "plain")
        await store.oweBroadcast(full.sipaAddress, { kind: "pool", source: { type: "slot" } })
      const timestamp = BigInt(Math.floor((today * DAY_MS + 60_000) / 1000))
      const wallet = {
        node: { getBlock: async () => ({ header: { globalVariables: { timestamp } } }) },
        networkId: "0xnet",
        getPrivateEvents,
      } as never
      const addresses = createSipaAddresses({
        page: {
          config: defaultConfig,
          chain: testPageChain(defaultConfig, testChain(), { tuple: SETS.plain }),
          now: () => Date.now(),
        },
        store,
        wallet: fixed("wallet", wallet),
        keys: fixed("keys", KEYS),
        discovery: () => fixed("discovery", {} as never),
        deployments: () => ({ read: async () => [] } as never),
        identity: memoryStore<IdentityView>({ value: null, loaded: true, failed: false }).readonly,
        railPending: memoryStore({ status: "pending", refreshing: false } as const).readonly,
        wakeBroadcasts: () => {},
        wake: async () => {},
        verified: { set: async () => SETS.verified, paid: () => new Set() },
      })
      const runtime = startRuntime([addresses.pool], {
        db: openDatabase(memoryBackend()),
        milestones: { after: async () => true, reached: () => true },
        visible: memoryStore(true).readonly,
        pace: createPace(),
        now: () => Date.now(),
        sinceLoad: () => performance.now(),
      })

      await runtime.wake(addresses.pool)
      runtime.stop()
      // The pool fills the plain rail alone: `verifiedFill` fills the verified one.
      if (fills === "verified") {
        expect(await loadRecords(store.view)).toHaveLength(1)
        await addresses.fillVerified(wallet, KEYS, Date.now())
      }

      const derived = (await loadRecords(store.view)).find(
        (r) => r.sipaAddress !== full.sipaAddress,
      )
      expect(derived?.slot).toEqual({
        day: today,
        nonce: selfSipaNonce(2),
        deployment: sipaPoolDeployment(SETS[fills]),
      })
      expect(!!derived?.verified).toBe(fills === "verified")
    },
  )
})
