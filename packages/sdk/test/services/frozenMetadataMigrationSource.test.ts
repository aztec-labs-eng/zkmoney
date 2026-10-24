import { describe, expect, it, vi } from "vitest"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { decodeExecutorRelayerPayload } from "@oxide/oxide-lib/executor.js"
import {
  L1OperationCondition,
  L1OperationConditionKind,
} from "@oxide/oxide-lib/l1_operation_calldata.js"
import {
  buildMigrationExecutorCall,
  decodeMigrationPayload,
} from "@oxide/oxide-lib/migration_executor.js"
import type { MigrationFundingBatch } from "@obsidion/core/types"
import type { SelfResolvedSipa } from "../../src/services/sipaSelfResolve.js"

/** The commitment the batch's deposit address pays its deposit under. */
const COMMITMENT = vi.hoisted(() => `0x${"c0".padStart(64, "0")}` as const)
vi.mock("../../src/services/migrationDeposit.js", async (original) => ({
  ...(await original<typeof import("../../src/services/migrationDeposit.js")>()),
  resolveMigrationDeposit: async () => ({
    sipaAddress: "0x0000000000000000000000000000000000000001",
    resolution: { recipientHash: COMMITMENT },
  }),
}))

const { FrozenMetadataMigrationSource, selectFrozenBatch } = await import(
  "../../src/services/FrozenMetadataMigrationSource.js"
)
const { ApprovalNeededError } = await import("../../src/services/metadataMigration.js")
type Runtime = import("../../src/services/FrozenMetadataMigrationSource.js").FrozenMigrationRuntime
type Candidate = import("../../src/services/FrozenMetadataMigrationSource.js").FrozenRefundCandidate

const UNIT = 10n ** 17n
const DUST = 2n
const SOURCE_PORTAL = "0x00000000000000000000000000000000000000a1"
const MIGRATION = {
  executor: "0x00000000000000000000000000000000000000e1",
  subsidy: "0x00000000000000000000000000000000000000e2",
  payoutToken: "0x00000000000000000000000000000000000000d1",
} as const

const AMOUNTS: Record<string, bigint> = {
  unit: 1n,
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

function fixture(candidates: Candidate[] = [note("small"), note("medium"), note("large")]) {
  const recipient = "0x0000000000000000000000000000000000000001" as const
  const saved = new Map<string, MigrationFundingBatch>()
  const runtime: Runtime = {
    identity: "isolated-source-toolchain-and-deployment",
    validate: vi.fn(async () => {}),
    candidates: vi.fn(async () => ({
      maxNotesPerBatch: 2,
      maxBatchAmount: 1000n * UNIT,
      candidates,
    })),
    build: vi.fn(async ({ ids }) => ({
      amount: ids.reduce((sum, id) => sum + (AMOUNTS[id] ?? 0n), 0n),
      operation: {
        target: EthAddress.fromString(SOURCE_PORTAL),
        payoutToken: EthAddress.fromString(recipient),
        calldata: Buffer.from("1234", "hex"),
        condition: L1OperationCondition.immediate(),
      },
    })),
    refunded: vi.fn(async () => false),
  }
  const options = {
    runtime,
    migration: MIGRATION,
    destinationAsset: recipient,
    destination: { portal: recipient, factory: recipient, rollupVersion: 5n, chainId: 1n },
    registered: { user: AztecAddress.ZERO },
    wallet: { node: {} },
    client: { getBlockNumber: async () => 1n, call: vi.fn(async () => ({})) },
    batches: {
      get: async (id: string) => saved.get(id),
      set: async (id: string, batch: MigrationFundingBatch) => {
        saved.set(id, structuredClone(batch))
      },
    },
  } as unknown as ConstructorParameters<typeof FrozenMetadataMigrationSource>[0]
  const make = () => new FrozenMetadataMigrationSource(options)
  const resolved = {
    sipaAddress: recipient,
    resolution: { recipientHash: COMMITMENT },
  } as unknown as SelfResolvedSipa
  const call = buildMigrationExecutorCall({
    executor: EthAddress.fromString(MIGRATION.executor),
    recipientCommitment: COMMITMENT,
  })
  return { runtime, recipient, resolved, call, saved, make, options, client: options.client }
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
      minimumNetAmount: need,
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

  it("takes a batch worth strictly more than the fee", () => {
    const at = (amount: bigint) =>
      selectFrozenBatch({
        candidates: [{ id: "d", amount: String(amount), kind: "frozen-deposit" }],
        maxNotesPerBatch: 10,
        maxBatchAmount: 10_000n * UNIT,
        minimumNetAmount: 5n + 1n,
      })
    expect(at(5n)).toBeUndefined()
    expect(at(5n + 1n)?.ids).toEqual(["d"])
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
        minimumNetAmount: 5n * UNIT,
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
    const select = (minimumNetAmount: bigint) =>
      selectFrozenBatch({
        candidates,
        maxNotesPerBatch: 10,
        maxBatchAmount: 1000n * UNIT,
        minimumNetAmount,
      })
    expect(select(5n * UNIT)).toMatchObject({ kind: "frozen-deposit", ids: ["d"] })
    expect(select(15n * UNIT)).toMatchObject({ kind: "escrow-note", ids: ["l"] })
  })

  it("refunds a deposit alone and never with notes", () => {
    const candidates: Candidate[] = [
      note("medium"),
      { id: "deposit", amount: String(AMOUNTS.deposit), kind: "frozen-deposit" },
    ]
    const select = (minimumNetAmount: bigint) =>
      selectFrozenBatch({
        candidates,
        maxNotesPerBatch: 10,
        maxBatchAmount: 1000n * UNIT,
        minimumNetAmount,
      })
    expect(select(1n)).toMatchObject({ kind: "note", ids: ["medium"] })
    expect(select(10n * UNIT)).toMatchObject({ kind: "frozen-deposit", ids: ["deposit"] })
  })
})

describe("frozen migration batch selection and restart", () => {
  it("selects a sufficient batch within the source limit before proving and rebuilds that selection", async () => {
    const f = fixture()
    await f.make().prepareRemaining(15n * UNIT)
    expect(f.runtime.build).toHaveBeenCalledWith({ kind: "note", ids: ["large", "small"] }, f.call)
    expect(f.saved.get("remaining-0")).toMatchObject({
      amount: String(21n * UNIT),
      sourceSelection: ["large", "small"],
      sourceKind: "note",
      approved: true,
    })
    vi.mocked(f.runtime.candidates).mockResolvedValue({
      maxNotesPerBatch: 2,
      maxBatchAmount: 1000n * UNIT,
      candidates: [note("new", 100n * UNIT), note("large"), note("small")],
    })
    const restored = await f.make().restore("remaining-0", f.resolved)
    expect(restored.netAmount).toBe(21n * UNIT)
    expect(f.runtime.build).toHaveBeenLastCalledWith(
      { kind: "note", ids: ["large", "small"] },
      f.call,
    )
  })

  it("takes a remainder too small to refund alone, and fills free slots with the smallest notes", async () => {
    const notes = (...ids: Array<"small" | "medium" | "large">) =>
      fixture(ids.map((id) => note(id)))
    let f = notes("small")
    await f.make().prepareRemaining(AMOUNTS.small! + 1n)
    expect(f.saved.size).toBe(0)
    f = notes("small", "large")
    await f.make().prepareRemaining(15n * UNIT)
    expect(f.saved.get("remaining-0")).toMatchObject({ amount: String(21n * UNIT) })
    expect(f.runtime.build).toHaveBeenLastCalledWith(
      { kind: "note", ids: ["large", "small"] },
      f.call,
    )
    // One batch is a proof and a passkey prompt, so a free slot is filled.
    f = notes("medium", "large")
    await f.make().prepareRemaining(15n * UNIT)
    expect(f.runtime.build).toHaveBeenLastCalledWith(
      { kind: "note", ids: ["large", "medium"] },
      f.call,
    )
  })

  it("plans no batch, so proves nothing, when no batch is sufficient", async () => {
    const f = fixture()
    await f.make().prepareRemaining(29n * UNIT)
    expect(f.runtime.build).not.toHaveBeenCalled()
    expect(f.saved.size).toBe(0)
  })

  it("rejects a proof that the deployed source verifier cannot execute, keeping only its selection", async () => {
    const f = fixture()
    vi.mocked(f.client.call).mockRejectedValue(new Error("source verifier rejected refund"))
    await expect(f.make().prepareRemaining(15n * UNIT)).rejects.toThrow("source verifier rejected")
    expect([...f.saved.values()]).toEqual([
      expect.objectContaining({ sourceSelection: ["large", "small"] }),
    ])
    expect(f.saved.get("remaining-0")).not.toHaveProperty("approved")
    expect(f.saved.get("remaining-0")).not.toHaveProperty("broadcastTx")
  })

  it("saves a batch's selection and reports it before that batch's approval", async () => {
    const f = fixture()
    const order: string[] = []
    vi.mocked(f.runtime.build).mockImplementationOnce(async (...args) => {
      order.push(`build after ${f.saved.size} saved`)
      return vi.mocked(f.runtime.build).getMockImplementation()!(...args)
    })
    await f.make().prepareRemaining(15n * UNIT, {
      onApproval: async (approved, total) => {
        order.push(`${approved} of ${total}, ${f.saved.size} saved`)
      },
    })
    expect(order).toEqual(["0 of 1, 1 saved", "build after 1 saved", "1 of 1, 1 saved"])
  })

  it("rejects a changed recipient and a batch already refunded on L1", async () => {
    const f = fixture()
    await f.make().prepareRemaining(15n * UNIT)
    await expect(
      f.make().restore("remaining-0", {
        ...f.resolved,
        sipaAddress: "0x0000000000000000000000000000000000000002",
      }),
    ).rejects.toThrow("does not match")
    vi.mocked(f.runtime.refunded).mockResolvedValue(true)
    await expect(f.make().restore("remaining-0", f.resolved)).rejects.toThrow(
      "already been refunded",
    )
  })

  it("rejects a partially refunded selection even when its proof is cached", async () => {
    const f = fixture()
    const source = f.make()
    await source.prepareRemaining(24n * UNIT)
    expect(f.runtime.build).toHaveBeenCalledWith({ kind: "note", ids: ["large", "medium"] }, f.call)
    vi.mocked(f.runtime.candidates).mockResolvedValue({
      maxNotesPerBatch: 2,
      maxBatchAmount: 1000n * UNIT,
      candidates: [note("medium")],
    })
    await expect(source.restore("remaining-0", f.resolved)).rejects.toThrow("no longer refundable")
    expect(f.runtime.build).toHaveBeenCalledTimes(1)
  })

  it("reuses the proof for a selection stored under another batch id", async () => {
    const f = fixture()
    const source = f.make()
    await source.prepareRemaining(15n * UNIT)
    f.saved.set("copy", f.saved.get("remaining-0")!)
    await source.restore("copy", f.resolved)
    await source.restore("remaining-0", f.resolved)
    expect(f.runtime.build).toHaveBeenCalledTimes(1)
  })

  it("restores a record written before deposit refunds as notes, and refuses a kind mismatch", async () => {
    const f = fixture()
    const batch = {
      binding: f.make().identity,
      recipient: f.recipient,
      amount: String(20n * UNIT),
      exitFee: "0",
      fromBlock: "1",
      sourceSelection: ["large"],
    }
    f.saved.set("old", batch)
    await f.make().restore("old", f.resolved)
    expect(f.runtime.build).toHaveBeenLastCalledWith({ kind: "note", ids: ["large"] }, f.call)
    f.saved.set("mismatch", { ...batch, sourceKind: "frozen-deposit" })
    await expect(f.make().restore("mismatch", f.resolved)).rejects.toThrow("no longer refundable")
  })

  it("migrates a source holding only a deposit", async () => {
    const f = fixture([{ id: "deposit", amount: String(AMOUNTS.deposit), kind: "frozen-deposit" }])
    expect(await f.make().state()).toBe("frozen")
    await f.make().prepareRemaining(15n * UNIT)
    expect(f.runtime.build).toHaveBeenCalledWith(
      { kind: "frozen-deposit", ids: ["deposit"] },
      f.call,
    )
    expect(f.saved.get("remaining-0")).toMatchObject({ sourceKind: "frozen-deposit" })
  })

  it("does not declare completion while a published remainder lacks a destination receipt", async () => {
    const f = fixture([])
    f.saved.set("remaining-0", {
      binding: f.make().identity,
      recipient: f.recipient,
      amount: String(20n * UNIT),
      exitFee: String(UNIT),
      fromBlock: "1",
      broadcastTx: "unknown",
      sourceSelection: ["large"],
    })
    expect(await f.make().remainingComplete()).toBe(false)
    f.saved.get("remaining-0")!.received = true
    expect(await f.make().remainingComplete()).toBe(true)
  })

  it("settles with a residual above the portal's amount cap, which no batch can take, after a fresh scan", async () => {
    const f = fixture([note("huge", 1001n * UNIT)])
    const source = f.make()
    await source.recoverRemaining()
    expect(f.runtime.build).not.toHaveBeenCalled()
    expect(f.saved.size).toBe(0)
    expect(await source.remainingComplete()).toBe(true)
    expect(f.runtime.candidates).toHaveBeenLastCalledWith({ fresh: true })
  })

  it("asks to move a remainder of one unit, and plans it as a batch", async () => {
    const f = fixture([note("unit")])
    const source = f.make()
    await expect(source.recoverRemaining()).rejects.toBeInstanceOf(ApprovalNeededError)
    expect(await source.remainingComplete()).toBe(false)
    await source.prepareRemaining(1n)
    expect(f.saved.get("remaining-0")).toMatchObject({
      amount: "1",
      exitFee: "0",
      sourceSelection: ["unit"],
      approved: true,
    })
  })

  it("offers the relayer no tip, so the whole batch reaches the deposit", async () => {
    const f = fixture()
    await f.make().prepareRemaining(15n * UNIT)
    expect(f.saved.get("remaining-0")).toMatchObject({ amount: String(21n * UNIT), exitFee: "0" })
    expect((await f.make().restore("remaining-0", f.resolved)).netAmount).toBe(21n * UNIT)
  })

  it("refuses to restore an unsent batch that offers a relayer tip", async () => {
    const f = fixture()
    await f.make().prepareRemaining(15n * UNIT)
    f.saved.set("remaining-0", { ...f.saved.get("remaining-0")!, exitFee: String(UNIT) })
    await expect(f.make().restore("remaining-0", f.resolved)).rejects.toThrow(
      "offers a relayer tip",
    )
  })

  it("plans again a remainder never sent that offers a relayer tip", async () => {
    const f = fixture([note("large")])
    f.saved.set("remaining-0", {
      binding: f.make().identity,
      recipient: f.recipient,
      amount: String(20n * UNIT),
      exitFee: String(UNIT),
      fromBlock: "1",
      day: 1,
      nonce: 1,
      sourceSelection: ["large"],
    })
    await f.make().prepareRemaining(1n)
    expect(f.saved.get("remaining-0")!.abandoned).toBe(true)
    expect(f.saved.get("remaining-1")).toMatchObject({ exitFee: "0", sourceSelection: ["large"] })
    expect(f.runtime.build).toHaveBeenCalledWith({ kind: "note", ids: ["large"] }, f.call)
  })
})

describe("a refund deposited by the migration executor", () => {
  it("proves each batch to the executor under its deposit address's commitment, with no tip", async () => {
    const f = fixture()
    await f.make().prepareRemaining(15n * UNIT)
    const [, call] = vi.mocked(f.runtime.build).mock.calls[0]!
    expect(call.executor.toString()).toBe(MIGRATION.executor)
    const payload = decodeMigrationPayload(call.userPayload)
    expect(payload.recipientCommitment.toString()).toBe(COMMITMENT)
    expect(payload.relayerTip).toBe(0n)
    expect(decodeExecutorRelayerPayload(call.relayerPayload).tipRecipient.isZero()).toBe(true)
  })

  it("simulates the refund against the source portal as the subsidy, and sends it through the subsidy", async () => {
    const f = fixture()
    await f.make().prepareRemaining(15n * UNIT)
    const { operation } = await f.make().restore("remaining-0", f.resolved)
    expect(f.client.call).toHaveBeenLastCalledWith({
      account: MIGRATION.subsidy,
      to: SOURCE_PORTAL,
      data: "0x1234",
    })
    expect(operation.target.toString()).toBe(MIGRATION.subsidy)
    expect(operation.payoutToken.toString()).toBe(MIGRATION.payoutToken)
    expect(operation.calldata).toEqual(Buffer.from("1234", "hex"))
    expect(operation.condition.kind).toBe(L1OperationConditionKind.Immediate)
  })

  it("binds its batches to the executor", async () => {
    const f = fixture()
    await f.make().prepareRemaining(15n * UNIT)
    const other = new FrozenMetadataMigrationSource({
      ...f.options,
      migration: { ...MIGRATION, executor: "0x00000000000000000000000000000000000000e3" },
    })
    expect(other.identity).not.toBe(f.make().identity)
    await expect(other.restore("remaining-0", f.resolved)).rejects.toThrow("does not match")
  })
  it("plans nothing, and holds everything as waiting, when the destination lists no executor", async () => {
    const f = fixture()
    const { migration: _, ...options } = f.options
    const source = new FrozenMetadataMigrationSource(options)
    expect(await source.quote({ first: 1n, later: 1n })).toEqual({
      movable: 0n,
      stranded: 0n,
      waiting: AMOUNTS.small! + AMOUNTS.medium! + AMOUNTS.large!,
      batches: 0,
      approvals: 0,
    })
    await source.prepareRemaining(1n)
    expect(f.saved.size).toBe(0)
    expect(f.runtime.build).not.toHaveBeenCalled()
    expect(await source.remainingComplete()).toBe(false)
  })
})

describe("frozen migration quote", () => {
  const minimums = { first: 15n * UNIT, later: DUST + 1n }
  const link: Candidate = {
    id: "link",
    amount: String(AMOUNTS.link),
    kind: "escrow-note",
    owner: "0xa",
  }

  it("counts no approval for a payment link's batch, which its fallback key signs", async () => {
    const f = fixture([note("large"), link])
    expect(await f.make().quote(minimums)).toMatchObject({ batches: 2, approvals: 1 })
    f.saved.clear()
    vi.mocked(f.runtime.candidates).mockResolvedValue({
      maxNotesPerBatch: 2,
      maxBatchAmount: 1000n * UNIT,
      candidates: [link],
    })
    const progress: [number, number][] = []
    await f.make().prepareRemaining(15n * UNIT, {
      onApproval: async (approved, total) => void progress.push([approved, total]),
    })
    expect(progress).toEqual([
      [0, 0],
      [0, 0],
    ])
    expect(await f.make().restore("remaining-0", f.resolved)).toMatchObject({
      asksApproval: false,
    })
  })

  it("quotes every batch a run takes, and leaves what none can afford stranded", async () => {
    // Two notes per batch: dust rides along with the large note; the rest can't pay a batch.
    const f = fixture([note("large"), note("d1", 1n), note("d2", 1n), note("d3", 1n)])
    expect(await f.make().quote(minimums)).toEqual({
      movable: AMOUNTS.large! + 1n,
      stranded: 2n,
      waiting: 0n,
      batches: 1,
      approvals: 1,
    })
  })

  it("strands no dust at a minimum of one unit", async () => {
    const f = fixture([note("large"), note("d1", 1n), note("d2", 1n), note("d3", 1n)])
    expect(await f.make().quote({ first: 1n, later: 1n })).toEqual({
      movable: AMOUNTS.large! + 3n,
      stranded: 0n,
      waiting: 0n,
      batches: 2,
      approvals: 2,
    })
  })

  it("splits notes above the portal's amount cap across batches", async () => {
    const f = fixture([note("a", 600n * UNIT), note("b", 600n * UNIT)])
    expect(await f.make().quote(minimums)).toMatchObject({
      movable: 1200n * UNIT,
      batches: 2,
    })
  })

  it("moves nothing when the first batch can't meet its minimum, even if later ones could", async () => {
    const f = fixture([note("medium")])
    expect(await f.make().quote(minimums)).toEqual({
      movable: 0n,
      stranded: AMOUNTS.medium,
      waiting: 0n,
      batches: 0,
      approvals: 0,
    })
    expect((await f.make().quote({ first: minimums.later, later: minimums.later })).movable).toBe(
      AMOUNTS.medium,
    )
  })

  it("counts a deposit by itself, and the runtime's waiting deposits apart", async () => {
    const f = fixture([
      note("dust", DUST),
      { id: "deposit", amount: String(AMOUNTS.deposit), kind: "frozen-deposit" },
    ])
    vi.mocked(f.runtime.candidates).mockResolvedValue({
      maxNotesPerBatch: 2,
      maxBatchAmount: 1000n * UNIT,
      candidates: [
        note("dust", DUST),
        { id: "deposit", amount: String(AMOUNTS.deposit), kind: "frozen-deposit" },
      ],
      waiting: 7n * UNIT,
    })
    expect(await f.make().quote(minimums)).toEqual({
      movable: AMOUNTS.deposit,
      stranded: DUST,
      waiting: 7n * UNIT,
      batches: 1,
      approvals: 1,
    })
  })
})
