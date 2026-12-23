// @vitest-environment node
/**
 * Earlier SIPA sets: a deployment that replaced its factory, table and implementations still holds
 * the addresses handed out under the set before. Discovery reads an event's address under each one.
 */
import { describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { sipaCursorKey, sipaSetsKey } from "../../../src/engine/deposits/sipaDeposits"
import {
  DAI,
  DEPOSIT_IMPL,
  FACTORY,
  FEE,
  L2_TOKEN,
  pipelineWorld,
  PORTAL,
  RECIPIENT,
  salt,
  TUPLE,
  VERIFIED,
  VERIFIED_SIPA,
  type PipelineWorld,
} from "./world"
import type { SipaSetRows } from "../../../src/oxide/sipaRows"

const ONE = 10n ** 18n
const OLD_FACTORY = "0x00000000000000000000000000000000000001f1" as Address
const OLD_TABLE = "0x00000000000000000000000000000000000001f2" as Address
const OLD_IMPL = "0x00000000000000000000000000000000000001f3" as Address
/** A clone of the earlier factory under an implementation the manifest does not list. */
const UNLISTED_IMPL = "0x00000000000000000000000000000000000001f4" as Address
/** The earlier table's deposit fee, unlike the current one's. */
const OLD_FEE = 3n * 10n ** 17n

const OLD_VERIFIED_FACTORY = "0x00000000000000000000000000000000000001f5" as Address
const OLD_VERIFIED_IMPL = "0x00000000000000000000000000000000000001f6" as Address

/** The verified set once its factory and table were replaced. */
const VERIFIED_REPLACED: SipaSetRows = {
  ...VERIFIED,
  tuple: {
    ...VERIFIED.tuple,
    priorSipaGenerations: [
      {
        depositSIPAFactory: OLD_VERIFIED_FACTORY,
        depositSIPAImplementation: OLD_VERIFIED_IMPL,
        forwardingTable: OLD_TABLE,
      },
    ],
  },
}

const REPLACED: OxideEnvTuple = {
  ...TUPLE,
  priorSipaGenerations: [
    { sipaFactory: OLD_FACTORY, forwardingTable: OLD_TABLE, depositSIPAImplementation: OLD_IMPL },
  ],
}

/** The earlier set's factory and table on the chain, answering for themselves. */
function earlierSet(w: PipelineWorld) {
  const factory = w.l1.contract(OLD_FACTORY, "factory")
  const table = w.l1.contract(OLD_TABLE, "table")
  table.row(DAI, 1, { portal: w.l1.contracts.portals[0]!, sweepTip: OLD_FEE })
  return { factory, table }
}

/** An event the account's PXE holds for an address handed out under the earlier set. */
async function earlierAddress(w: PipelineWorld, n: number, implementation = OLD_IMPL) {
  const sipa = await w.derive(salt(n), {
    sipaFactory: OLD_FACTORY,
    forwardingTable: OLD_TABLE,
    implementation,
  })
  w.l2.emit(L2_TOKEN, sipa.recipient, { salt: sipa.salt, intentHash: sipa.intentHash })
  return sipa
}

const scan = { tuple: REPLACED }
const pass = { scan, claim: { tuple: REPLACED } }

describe("earlier SIPA sets", () => {
  it("files a swept deposit at its earlier set's address, with that set's origin, priced on its table, and claims it", async () => {
    const w = await pipelineWorld()
    earlierSet(w)
    const sipa = await earlierAddress(w, 1)
    w.pay(sipa.address, ONE)
    w.sweep(sipa, 7n)

    const { claimed } = await w.pass(pass)

    expect(claimed).toMatchObject({ claimed: 1, failed: 0 })
    expect(await w.get(sipa.address)).toMatchObject({
      phase: "claimed",
      fee: OLD_FEE.toString(),
      origin: {
        protocol: "account",
        sipaFactory: OLD_FACTORY,
        forwardingTable: OLD_TABLE,
        implementation: OLD_IMPL,
      },
    })
  })

  it("files a funded, unswept earlier-set address with what it holds on its first pass, beside the event's own claimed address", async () => {
    const w = await pipelineWorld()
    earlierSet(w)
    const sipa = await earlierAddress(w, 1)
    const own = await w.derive(salt(1))
    w.pay(own.address, ONE)
    w.sweep(own, 7n)
    w.pay(sipa.address, ONE)

    await w.pass(pass)

    expect(await w.get(sipa.address)).toMatchObject({
      phase: "sweeping",
      heldBalance: ONE.toString(),
      origin: { sipaFactory: OLD_FACTORY },
    })
    expect(await w.get(own.address)).toMatchObject({ phase: "claimed", claimedInboxIndexes: ["7"] })
    expect(w.l2.claims.map((c) => c.inboxIndex)).toEqual([7n])
  })

  it.each([
    ["together with", 0n],
    ["long after", 1_000n],
  ])("claims an earlier-set address paid %s its salt's verified address", async (_when, later) => {
    const w = await pipelineWorld(undefined, VERIFIED)
    earlierSet(w)
    const sipa = await earlierAddress(w, 1)
    const verified = await w.derive(salt(1), VERIFIED_SIPA)
    w.pay(verified.address, ONE)
    w.sweep(verified, 7n)
    if (later) {
      await w.pass(pass)
      w.l1.head += later
    }
    w.pay(sipa.address, ONE)
    w.sweep(sipa, 8n)

    await w.pass(pass)

    expect(await w.get(sipa.address)).toMatchObject({
      phase: "claimed",
      origin: { sipaFactory: OLD_FACTORY },
    })
    expect(w.l2.claims.map((c) => c.inboxIndex).sort()).toEqual([7n, 8n])

    const plain = await w.derive(salt(1))
    w.pay(plain.address, ONE)
    await w.pass(pass)
    expect(await w.get(plain.address)).toMatchObject({ phase: "sweeping" })
  })

  it("claims an earlier-set and a plain address swept together, after their sweep did not read once", async () => {
    const w = await pipelineWorld(undefined, VERIFIED)
    earlierSet(w)
    const sipa = await earlierAddress(w, 1)
    const plain = await w.derive(salt(1))
    const verified = await w.derive(salt(1), VERIFIED_SIPA)
    w.pay(verified.address, ONE)
    w.sweep(verified, 7n)
    await w.pass(pass)
    w.l1.head += 1_000n
    await w.pass(pass)

    w.l1.head += 1_000n
    const block = w.l1.head - 500n
    const tx = w.l1.tx()
    for (const [swept, index] of [
      [plain, 8n],
      [sipa, 9n],
    ] as const) {
      w.pay(swept.address, ONE, DAI, block)
      w.sweep(swept, index, { block, tx })
    }
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    w.l1.failing = (call) => call.method === "eth_getTransactionReceipt"
    await w.pass(pass)
    w.l1.failing = () => false
    warn.mockRestore()
    await w.pass(pass)

    expect(w.l2.claims.map((c) => c.inboxIndex).sort()).toEqual([7n, 8n, 9n])
  })

  it("keeps reading an unfunded event's earlier-set address, and files it once funds arrive", async () => {
    const w = await pipelineWorld()
    earlierSet(w)
    const sipa = await earlierAddress(w, 1)
    await w.pass({ scan })
    expect(await w.get(sipa.address)).toBeUndefined()

    w.pay(sipa.address, ONE)
    w.sweep(sipa, 7n)
    await w.pass(pass)

    expect(await w.get(sipa.address)).toMatchObject({
      phase: "claimed",
      origin: { sipaFactory: OLD_FACTORY },
    })
  })

  it("backfills an earlier set the cursor was not read with, once", async () => {
    const w = await pipelineWorld()
    earlierSet(w)
    const sipa = await earlierAddress(w, 1)
    w.pay(sipa.address, ONE, DAI, w.l1.head - 600n)
    w.sweep(sipa, 7n, { block: w.l1.head - 500n })
    // A pass that did not know the earlier set leaves the event a record and the cursor at the head.
    await w.pass()
    w.l1.head += 1000n

    await w.pass(pass)
    expect(await w.get(sipa.address)).toMatchObject({
      phase: "claimed",
      origin: { sipaFactory: OLD_FACTORY },
    })

    const cursor = (await w.cursor())!
    w.l1.head += 1n
    w.l1.calls.length = 0
    await w.scan(scan)
    const starts = w.l1.calls.filter((c) => c.range).map((c) => c.range![0])
    expect(starts.every((start) => start >= cursor - 128n)).toBe(true)
  })

  it("leaves the backfill to a discovery pass when a pass without events runs first", async () => {
    const w = await pipelineWorld()
    earlierSet(w)
    const sipa = await earlierAddress(w, 1)
    w.pay(sipa.address, ONE, DAI, w.l1.head - 600n)
    w.sweep(sipa, 7n, { block: w.l1.head - 500n })
    await w.pass()
    w.l1.head += 1000n

    await w.scan({ ...scan, discover: false })
    await w.pass(pass)

    expect(await w.get(sipa.address)).toMatchObject({
      phase: "claimed",
      origin: { sipaFactory: OLD_FACTORY },
    })
  })

  it("files an earlier set's stray with its origin in a pass without events, then reads only the head", async () => {
    const w = await pipelineWorld()
    const { factory } = earlierSet(w)
    const sipa = await earlierAddress(w, 1)
    factory.intentOf.set(sipa.address.toLowerCase(), 1)
    await w.pass()
    w.pay(sipa.address, ONE)
    w.sweep(sipa, 7n)
    w.l1.head += 1n

    await w.scan({ ...scan, discover: false })
    expect(await w.get(sipa.address)).toMatchObject({
      origin: { sipaFactory: OLD_FACTORY, forwardingTable: OLD_TABLE, implementation: OLD_IMPL },
    })

    await w.pass(pass)
    expect(await w.get(sipa.address)).toMatchObject({ phase: "claimed", fee: OLD_FEE.toString() })
    w.l1.calls.length = 0
    await w.scan({ ...scan, discover: false })
    expect(w.l1.count({ method: "eth_getLogs" })).toBe(0)
  })

  it("ignores a deposit to its commitment that no factory's clone made, and keeps reading only the head", async () => {
    const w = await pipelineWorld()
    earlierSet(w)
    const sipa = await w.announced(1)
    await w.pass(pass)
    const forger = "0x00000000000000000000000000000000000000d5" as Address
    w.pay(forger, ONE)
    w.sweep({ address: forger, commitment: sipa.commitment }, 9n)
    w.l1.head += 1n

    await w.scan({ ...scan, discover: false })
    expect(await w.get(forger)).toBeUndefined()
    w.l1.calls.length = 0
    await w.scan({ ...scan, discover: false })
    expect(w.l1.count({ method: "eth_getLogs" })).toBe(0)
  })

  it("keeps an unread stray's block on a claimed address paid again whose republish waits", async () => {
    const w = await pipelineWorld()
    const { factory } = earlierSet(w)
    const sipa = await w.announced(1, { resweepable: true })
    w.pay(sipa.address, ONE, DAI, w.l1.head - 510n)
    w.sweep(sipa, 7n, { block: w.l1.head - 500n })
    await w.pass(pass)
    expect(await w.get(sipa.address)).toMatchObject({ phase: "claimed" })
    const clone = await w.derive(salt(1), {
      sipaFactory: OLD_FACTORY,
      forwardingTable: OLD_TABLE,
      implementation: UNLISTED_IMPL,
    })
    factory.intentOf.set(clone.address.toLowerCase(), 1)
    w.l1.head += 1000n
    w.pay(sipa.address, ONE)
    w.pay(clone.address, ONE, DAI, w.l1.head - 600n)
    w.sweep(clone, 8n, { block: w.l1.head - 500n })

    w.l2.headError = new Error("node down")
    w.l1.failing = (c) => c.method === "eth_getTransactionReceipt"
    await w.scan({ ...scan, discover: false })
    w.l1.failing = () => false
    w.l2.headError = undefined
    w.l1.head += 1000n
    await w.scan(scan)

    expect(await w.get(clone.address)).toMatchObject({ messageSecret: salt(1).toString() })
  })

  it("fills the origin of an earlier-set record filed without one", async () => {
    const w = await pipelineWorld()
    earlierSet(w)
    const sipa = await earlierAddress(w, 1)
    await w.saved(sipa, { phase: "broadcast", replayed: true })
    w.pay(sipa.address, ONE)
    w.sweep(sipa, 7n)

    await w.pass(pass)

    expect(await w.get(sipa.address)).toMatchObject({
      phase: "claimed",
      origin: { sipaFactory: OLD_FACTORY, forwardingTable: OLD_TABLE },
    })
  })

  it("leaves a record whose plan failed under a new set its whole history to re-read, and records the set", async () => {
    const w = await pipelineWorld()
    earlierSet(w)
    await w.db.write(async (tx) =>
      tx.put(sipaCursorKey(PORTAL, RECIPIENT.toString()), String(w.l1.head - 1n)),
    )
    const observedFrom = (w.l1.head - 1_000n).toString()
    await w.saved(await w.announced(2), { phase: "broadcast", observedFrom })
    const failing = await w.derive(salt(1))
    await w.saved(failing, { phase: "broadcast", intent: "registration", observedFrom })
    const registration = w.l1.implementations.get(2)!
    w.l1.implementations.delete(2)

    await w.scan(scan)
    const backfill = w.l1.calls.find((c) => c.range)!.range![0]
    expect(await w.get(failing.address)).toMatchObject({ rescanFrom: backfill.toString() })
    expect(await w.db.get(sipaSetsKey(RECIPIENT.toString()))).toBeDefined()

    w.l1.implementations.set(2, registration)
    const cursor = (await w.cursor())!
    w.l1.head += 1n
    w.l1.calls.length = 0
    await w.scan(scan)
    const starts = new Set(w.l1.calls.filter((c) => c.range).map((c) => c.range![0]))
    expect(starts).toEqual(new Set([backfill, cursor - 128n]))
  })

  it("adopts a stray that only the earlier set's factory vouches for", async () => {
    const w = await pipelineWorld()
    const { factory } = earlierSet(w)
    const clone = await earlierAddress(w, 1, UNLISTED_IMPL)
    factory.intentOf.set(clone.address.toLowerCase(), 1)
    w.pay(clone.address, ONE)
    w.sweep(clone, 7n)

    await w.scan(scan)

    expect(await w.get(clone.address)).toMatchObject({
      messageSecret: salt(1).toString(),
      replayed: true,
    })
  })

  it("reads every event's earlier-set addresses in the pass's own requests", async () => {
    const w = await pipelineWorld()
    earlierSet(w)
    for (const n of [1, 2, 3]) await w.announced(n)
    const claimed = await w.announced(4)
    w.pay(claimed.address, ONE)
    w.sweep(claimed, 7n)

    await w.pass(pass)
    w.l1.head += 1n
    w.l1.calls.length = 0
    await w.scan(scan)

    expect(w.l1.count({ method: "eth_getLogs" })).toBe(3)
    expect(w.l1.count({ fn: "aggregate3" })).toBe(1)
  })

  // A device handed out the earlier-set address before the set was replaced, and another reused
  // its slot under the current set: one of the two is paid first, the other later.
  it.each([
    { device: "that replayed the event", first: "current", handedOut: false },
    { device: "that handed out the newer address", first: "current", handedOut: true },
    { device: "that handed out the older address", first: "earlier", handedOut: true },
  ] as const)(
    "files a late payment to the slot's other address on a device $device, and claims each sweep once",
    async ({ first, handedOut }) => {
      const w = await pipelineWorld()
      earlierSet(w)
      const current = {
        sipa: await w.announced(1),
        origin: { sipaFactory: FACTORY, implementation: DEPOSIT_IMPL },
        fee: FEE,
      }
      const earlier = {
        sipa: await w.derive(salt(1), {
          sipaFactory: OLD_FACTORY,
          forwardingTable: OLD_TABLE,
          implementation: OLD_IMPL,
        }),
        origin: { sipaFactory: OLD_FACTORY, implementation: OLD_IMPL },
        fee: OLD_FEE,
      }
      const [{ sipa }, late] = first === "current" ? [current, earlier] : [earlier, current]
      if (handedOut) await w.saved(sipa)
      w.pay(sipa.address, ONE)
      w.sweep(sipa, 7n)
      await w.pass(pass)
      w.l1.head += 100n
      w.pay(late.sipa.address, ONE)

      await w.pass(pass)
      expect(await w.get(late.sipa.address)).toMatchObject({
        phase: "sweeping",
        heldBalance: ONE.toString(),
        origin: late.origin,
      })

      w.sweep(late.sipa, 8n)
      await w.pass(pass)
      expect(await w.get(late.sipa.address)).toMatchObject({
        phase: "claimed",
        fee: late.fee.toString(),
        claimedInboxIndexes: ["8"],
      })
      expect(await w.get(sipa.address)).toMatchObject({
        phase: "claimed",
        claimedInboxIndexes: ["7"],
      })
      expect(w.l2.claims.map((c) => c.inboxIndex)).toEqual([7n, 8n])
    },
  )
})

/** One event's address under a replaced verified factory, and under the current one. */
async function replacedVerified() {
  const w = await pipelineWorld(undefined, VERIFIED_REPLACED)
  const factory = w.l1.contract(OLD_VERIFIED_FACTORY, "typed-factory")
  factory.implementation = OLD_VERIFIED_IMPL
  factory.table = OLD_TABLE
  const table = w.l1.contract(OLD_TABLE, "typed-table")
  table.row(DAI, OLD_VERIFIED_FACTORY, { portal: PORTAL, sweepTip: OLD_FEE })
  const earlier = await w.announced(1, {
    perTypeFactory: OLD_VERIFIED_FACTORY,
    implementation: OLD_VERIFIED_IMPL,
    forwardingTable: OLD_TABLE,
  })
  return { w, earlier, current: await w.derive(salt(1), VERIFIED_SIPA) }
}

describe("earlier verified SIPA sets", () => {
  it.each([
    ["a discovery pass", true],
    ["a pass without events", false],
  ])(
    "claims a deposit to a replaced verified factory's address that %s finds",
    async (_, discover) => {
      const { w, earlier, current } = await replacedVerified()
      if (!discover) {
        await w.pass()
        w.l1.head += 1_000n
      }
      w.pay(earlier.address, ONE)
      w.sweep(earlier, 7n)
      if (!discover) {
        await w.scan({ discover })
        expect(await w.get(earlier.address)).toMatchObject({
          verified: { authorizations: [] },
          origin: { sipaFactory: OLD_VERIFIED_FACTORY },
        })
      }

      await w.pass()

      expect(await w.get(earlier.address)).toMatchObject({
        phase: "claimed",
        fee: OLD_FEE.toString(),
        verified: { authorizations: [] },
        origin: {
          protocol: "factory",
          sipaFactory: OLD_VERIFIED_FACTORY,
          forwardingTable: OLD_TABLE,
          implementation: OLD_VERIFIED_IMPL,
        },
      })
      expect(w.l2.claims.map((c) => c.inboxIndex)).toEqual([7n])
      expect(await w.get(current.address)).toBeUndefined()
    },
  )

  it("reads the history of a replaced verified factory's addresses once its set is listed", async () => {
    const { w, earlier } = await replacedVerified()
    const unlisted = { scan: { verified: VERIFIED } }
    await w.pass(unlisted)
    w.pay(earlier.address, ONE)
    w.sweep(earlier, 7n)
    await w.pass(unlisted)
    w.l1.head += 1_000n
    await w.pass(unlisted)
    expect(await w.get(earlier.address)).toBeUndefined()

    await w.pass()

    expect(await w.get(earlier.address)).toMatchObject({ phase: "claimed" })
  })

  // The plain address reads while neither verified one does, and neither has a record yet.
  it.each([
    ["unused", []],
    ["swept on its own", [9n]],
  ])(
    "reads both sets' shared sweep again after its receipt did not read, the plain address %s",
    async (_, plainSweeps) => {
      const { w, earlier, current } = await replacedVerified()
      const block = w.l1.head - 500n
      const plain = await w.derive(salt(1))
      for (const index of plainSweeps) {
        w.pay(plain.address, ONE)
        w.sweep(plain, index, { block })
      }
      w.pay(earlier.address, ONE)
      w.pay(current.address, ONE)
      const { tx } = w.sweep(earlier, 7n, { block })
      w.sweep(current, 8n, { block, tx })
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
      w.l1.failing = (call) => call.method === "eth_getTransactionReceipt"
      expect(await w.scan()).toMatchObject({ complete: false })
      warn.mockRestore()
      w.l1.failing = () => false

      await w.pass()

      for (const sipa of [earlier, current])
        expect(await w.get(sipa.address)).toMatchObject({ phase: "claimed" })
      expect(w.l2.claims.map((c) => c.inboxIndex).sort()).toEqual([7n, 8n, ...plainSweeps])
    },
  )

  it("files the current verified address once paid, after the replaced factory's got its record", async () => {
    const { w, earlier, current } = await replacedVerified()
    w.pay(earlier.address, ONE)
    w.sweep(earlier, 7n)
    await w.pass()
    w.l1.head += 1_000n
    await w.pass()

    w.pay(current.address, ONE)
    await w.pass()

    expect(await w.get(current.address)).toMatchObject({
      phase: "sweeping",
      verified: { authorizations: [] },
      origin: { sipaFactory: VERIFIED_SIPA.perTypeFactory },
    })
  })
})
