import { describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { MigrationFundingBatch } from "@obsidion/core/types"
import {
  FrozenMetadataMigrationSource,
  MINIMUM_RELAYED_REFUND,
  selectFrozenBatch,
  type FrozenMigrationRuntime as Runtime,
  type FrozenRefundCandidate as Candidate,
} from "../../../src/services/migration/FrozenMetadataMigrationSource.js"

const addr = (byte: string) => `0x${byte.repeat(20)}` as `0x${string}`
const ROUTE = { executor: addr("e1"), sourcePortal: addr("51"), destinationPortal: addr("de") }
/** A tenth of a token. */
const UNIT = 10n ** 17n

const AMOUNTS: Record<string, bigint> = {
  small: UNIT,
  medium: 8n * UNIT,
  large: 20n * UNIT,
  deposit: 30n * UNIT,
  link: 20n * UNIT,
}
const note = (id: string, amount = AMOUNTS[id]!): Candidate => ({
  id,
  amount: String(amount),
  kind: "note",
})

/** A frozen source on the migration route. It plans and quotes, and sends nothing. */
function fixture(candidates: Candidate[] = [note("small"), note("medium"), note("large")]) {
  const saved = new Map<string, MigrationFundingBatch>()
  const amounts = new Map(candidates.map((c) => [c.id, BigInt(c.amount)]))
  const runtime: Runtime = {
    identity: "isolated-source-toolchain-and-deployment",
    migration: ROUTE,
    validate: vi.fn(async () => {}),
    candidates: vi.fn(async () => ({
      maxNotesPerBatch: 2,
      maxBatchAmount: 1000n * UNIT,
      candidates,
    })),
    build: vi.fn(async ({ ids }: { ids: string[] }) => ({
      amount: ids.reduce((sum, id) => sum + (amounts.get(id) ?? AMOUNTS[id] ?? 0n), 0n),
      call: { to: ROUTE.sourcePortal, data: "0x1234" as const },
    })),
    refunded: vi.fn(async () => false),
  }
  const options = {
    runtime,
    owner: addr("0a"),
    destinationAsset: addr("55"),
    destination: {
      portal: ROUTE.destinationPortal,
      generation: { depositSIPAFactory: addr("fa") },
      rollupVersion: 5n,
    },
    migration: { user: AztecAddress.ZERO },
    selfResolver: { resolve: async () => ({ messageSecret: { toBigInt: () => 7n } }) },
    wallet: { node: {} },
    client: {
      getBlockNumber: async () => 1n,
      call: vi.fn(async () => ({})),
      readContract: vi.fn(async () => 10n ** 30n),
    },
    batches: {
      get: async (id: string) => saved.get(id),
      set: async (id: string, batch: MigrationFundingBatch) => {
        saved.set(id, structuredClone(batch))
      },
    },
  } as unknown as ConstructorParameters<typeof FrozenMetadataMigrationSource>[0]
  const make = () => new FrozenMetadataMigrationSource(options)
  return { runtime, saved, make }
}

/** Runs selection to exhaustion, as successive recoveries do; returns the batches and what is left. */
function partition(
  amounts: bigint[],
  need: bigint,
  maxNotesPerBatch = 10,
  maxBatchAmount = 10_000n,
) {
  let left = amounts.map((amount, i) => note(`n${i}`, amount))
  const batches: bigint[] = []
  for (;;) {
    const batch = selectFrozenBatch({
      candidates: left,
      maxNotesPerBatch,
      maxBatchAmount,
      minimumAmount: need,
    })
    if (!batch) return { batches, left: left.reduce((sum, c) => sum + BigInt(c.amount), 0n) }
    batches.push(batch.amount)
    left = left.filter((c) => !batch.ids.includes(c.id))
  }
}

const ones = (n: number) => Array.from({ length: n }, () => 1n)

describe("frozen refund batch selection", () => {
  it.each([
    ["60,60,40,40 and 16 dust", [60n, 60n, 40n, 40n, ...ones(16)]],
    ["70,60,45,25 and 16 dust", [70n, 60n, 45n, 25n, ...ones(16)]],
  ])("leaves no affordable value behind for %s", (_, amounts) => {
    const { batches, left } = partition(amounts, 100n)
    expect(batches).toHaveLength(2)
    expect(batches.every((amount) => amount >= 100n)).toBe(true)
    expect(left).toBe(0n)
  })

  it("lets dust ride along up to the note limit", () => {
    expect(partition([150n, ...ones(12)], 100n, 10)).toEqual({ batches: [159n], left: 3n })
  })

  it("moves at least the minimum", () => {
    const at = (amount: bigint) =>
      selectFrozenBatch({
        candidates: [{ id: "d", amount: String(amount), kind: "frozen-deposit" }],
        maxNotesPerBatch: 10,
        maxBatchAmount: 10_000n * UNIT,
        minimumAmount: 6n,
      })
    expect(at(5n)).toBeUndefined()
    expect(at(6n)?.ids).toEqual(["d"])
  })

  it("keeps a note batch within the portal's amount cap", () => {
    expect(partition([60n, 50n, 45n], 50n, 10, 95n).batches).toEqual([95n, 60n])
    expect(partition([60n, 50n, 45n], 50n, 10, 94n).batches).toEqual([50n, 60n])
  })

  it("refunds a payment link's notes together, apart from the account's and another link's", () => {
    const link = (id: string, owner: string, amount: bigint): Candidate => ({
      id,
      amount: String(amount),
      kind: "escrow-note",
      owner,
    })
    const candidates = [
      note("small"),
      link("a1", "0xa", 6n * UNIT),
      link("a2", "0xa", 6n * UNIT),
      link("b1", "0xb", 10n * UNIT),
    ]
    const select = (left: Candidate[]) =>
      selectFrozenBatch({
        candidates: left,
        maxNotesPerBatch: 10,
        maxBatchAmount: 1000n * UNIT,
        minimumAmount: 6n * UNIT,
      })
    expect(select(candidates)).toEqual({
      kind: "escrow-note",
      ids: ["a1", "a2"],
      amount: 12n * UNIT,
    })
    expect(select(candidates.filter((c) => c.owner !== "0xa"))).toEqual({
      kind: "escrow-note",
      ids: ["b1"],
      amount: 10n * UNIT,
    })
    expect(() => select([{ id: "x", amount: "1", kind: "escrow-note" }])).toThrow(
      "Invalid frozen-source candidate",
    )
  })

  it("takes a payment link's batch only once no deposit clears the minimum", () => {
    const candidates: Candidate[] = [
      { id: "l", amount: String(20n * UNIT), kind: "escrow-note", owner: "0xa" },
      { id: "d", amount: String(10n * UNIT), kind: "frozen-deposit" },
    ]
    const select = (minimumAmount: bigint) =>
      selectFrozenBatch({
        candidates,
        maxNotesPerBatch: 10,
        maxBatchAmount: 1000n * UNIT,
        minimumAmount,
      })
    expect(select(6n * UNIT)).toMatchObject({ kind: "frozen-deposit", ids: ["d"] })
    expect(select(16n * UNIT)).toMatchObject({ kind: "escrow-note", ids: ["l"] })
  })

  it("refunds a deposit alone and never with notes", () => {
    const candidates: Candidate[] = [
      note("medium"),
      { id: "deposit", amount: String(AMOUNTS.deposit), kind: "frozen-deposit" },
    ]
    const select = (minimumAmount: bigint) =>
      selectFrozenBatch({
        candidates,
        maxNotesPerBatch: 10,
        maxBatchAmount: 1000n * UNIT,
        minimumAmount,
      })
    expect(select(1n)).toMatchObject({ kind: "note", ids: ["medium"] })
    expect(select(11n * UNIT)).toMatchObject({ kind: "frozen-deposit", ids: ["deposit"] })
  })
})

describe("a frozen source on the migration route", () => {
  it("refuses a runtime without the destination's migration route", () => {
    const f = fixture()
    delete (f.runtime as { migration?: unknown }).migration
    expect(() => f.make()).toThrow(
      "A frozen source moves funds only through the destination's migration executor",
    )
  })

  it.each([
    ["what is worth a relay", MINIMUM_RELAYED_REFUND, true],
    ["nothing worth less than one", MINIMUM_RELAYED_REFUND - 1n, false],
    ["nothing above the portal's amount cap", 1001n * UNIT, false],
  ])("moves %s", async (_, amount, movable) => {
    expect(
      await fixture([note("n", amount)])
        .make()
        .movable(),
    ).toBe(movable)
  })

  it("plans an unsent batch again once the deployments it was planned for changed", async () => {
    const f = fixture([note("large")])
    const source = f.make()
    await source.prepareRemaining()
    const planned = f.saved.get("remaining-0")!
    f.saved.set("remaining-0", { ...planned, binding: "planned-for-the-old-deployments" })
    await source.prepareRemaining()
    expect(f.saved.get("remaining-0")).toMatchObject({ abandoned: true })
    expect(f.saved.get("remaining-1")).toMatchObject({
      binding: planned.binding,
      sourceSelection: ["large"],
    })
    expect(f.saved.get("remaining-1")!.abandoned).toBeUndefined()
  })

  it("follows a batch sent for the old deployments under these, and never plans its funds again", async () => {
    const f = fixture([note("large")])
    const source = f.make()
    await source.prepareRemaining()
    const planned = f.saved.get("remaining-0")!
    f.saved.set("remaining-0", {
      ...planned,
      binding: "planned-for-the-old-deployments",
      broadcastTx: "0x01",
      sentAt: 1,
    })
    await source.prepareRemaining()
    expect(f.saved.get("remaining-0")).toMatchObject({
      binding: planned.binding,
      broadcastTx: "0x01",
    })
    expect(f.saved.get("remaining-0")!.abandoned).toBeUndefined()
    expect(f.saved.has("remaining-1")).toBe(false)
    expect(await source.remainingSent()).toBe(true)
    // Its refund ran, so the source holds nothing: the run still has the batch to follow.
    vi.mocked(f.runtime.candidates).mockResolvedValue({
      maxNotesPerBatch: 2,
      maxBatchAmount: 1000n * UNIT,
      candidates: [],
    })
    expect(await source.state()).toBe("frozen")
    expect(await fixture([]).make().state()).toBe("empty")
  })

  it("halts on a batch sent for the old deployments whose coordinates no longer derive its commitment", async () => {
    const f = fixture([note("large")])
    const source = f.make()
    await source.prepareRemaining()
    const planned = f.saved.get("remaining-0")!
    const other = `0x${"ab".repeat(32)}` as `0x${string}`
    f.saved.set("remaining-0", {
      ...planned,
      binding: "planned-for-the-old-deployments",
      broadcastTx: "0x01",
      recipient: other,
      direct: { ...planned.direct!, recipientCommitment: other },
    })
    await expect(source.prepareRemaining()).rejects.toMatchObject({ halt: "recipient" })
    expect(f.saved.get("remaining-0")!.binding).toBe("planned-for-the-old-deployments")
  })

  it("settles with a stranded residual no batch can take, after a fresh scan", async () => {
    const f = fixture([note("whale", 1001n * UNIT)])
    const source = f.make()
    await source.recoverRemaining()
    expect(f.runtime.build).not.toHaveBeenCalled()
    expect(f.saved.size).toBe(0)
    expect(await source.remainingComplete()).toBe(true)
    expect(f.runtime.candidates).toHaveBeenLastCalledWith({ fresh: true })
  })

  it("abandons an unsent selection when another wallet has already moved it", async () => {
    const candidates = [note("large")]
    const f = fixture(candidates)
    await f.make().prepareRemaining()
    candidates.length = 0
    const restarted = f.make()
    expect(await restarted.state()).toBe("empty")
    expect(await restarted.observeSubmitted(false)).toBe("replan")
    await restarted.prepareRemaining()
    expect(f.saved.get("remaining-0")).toMatchObject({ abandoned: true })
    expect(await restarted.remainingComplete()).toBe(true)
  })
})

describe("frozen migration quote", () => {
  const link: Candidate = {
    id: "link",
    amount: String(AMOUNTS.link),
    kind: "escrow-note",
    owner: "0xa",
  }

  it("counts no approval for a payment link's batch, which its fallback key signs", async () => {
    const f = fixture([note("large"), link])
    expect(await f.make().quote()).toMatchObject({ batches: 2, approvals: 1 })
  })

  it("quotes every batch a run takes, and strands what is not worth a relay", async () => {
    // Two notes per batch: dust rides along with the large note, and the rest of it stays.
    const f = fixture([note("large"), note("d1", 1n), note("d2", 1n), note("d3", 1n)])
    expect(await f.make().quote()).toEqual({
      movable: AMOUNTS.large! + 1n,
      stranded: 2n,
      waiting: 0n,
      batches: 1,
      approvals: 1,
    })
  })

  it("splits notes above the portal's amount cap across batches, and strands one above it", async () => {
    const f = fixture([note("a", 600n * UNIT), note("b", 600n * UNIT), note("c", 1001n * UNIT)])
    expect(await f.make().quote()).toMatchObject({
      movable: 1200n * UNIT,
      stranded: 1001n * UNIT,
      batches: 2,
    })
  })

  it("counts a deposit by itself, and the runtime's waiting deposits apart", async () => {
    const candidates = [
      note("small"),
      { id: "deposit", amount: String(AMOUNTS.deposit), kind: "frozen-deposit" as const },
    ]
    const f = fixture(candidates)
    vi.mocked(f.runtime.candidates).mockResolvedValue({
      maxNotesPerBatch: 2,
      maxBatchAmount: 1000n * UNIT,
      candidates,
      waiting: 7n * UNIT,
    })
    expect(await f.make().quote()).toEqual({
      movable: AMOUNTS.deposit! + AMOUNTS.small!,
      stranded: 0n,
      waiting: 7n * UNIT,
      batches: 2,
      approvals: 2,
    })
  })
})
