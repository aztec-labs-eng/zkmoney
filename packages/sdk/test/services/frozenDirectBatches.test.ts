import { beforeEach, describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { TxExecutionResult } from "@aztec-labs/stdlib/tx"
import type { MigrationFundingBatch } from "@obsidion/core/types"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import {
  computeL1OperationId,
  L1OperationCondition,
  type BroadcastL1Operation,
} from "@oxide/oxide-lib/l1_operation_calldata.js"

const commitment = (day: number, nonce: number) =>
  `0x${String(day * 1000 + nonce).padStart(64, "0")}` as `0x${string}`

const chain = vi.hoisted(() => ({
  next: 0,
  quoteTip: vi.fn(),
  depositCalls: vi.fn(async () => [{ sipa: true }]),
  broadcastOperations: [] as unknown[],
  resolveDeposit: vi.fn(async (_c: unknown, day: number, nonce: number) => ({
    sipaAddress: `0x${String(day * 1000 + nonce).padStart(40, "0")}`,
    resolution: { messageSecret: { day, nonce } },
  })),
}))
vi.mock("../../src/services/metadataMigration.js", async (original) => ({
  ...(await original<typeof import("../../src/services/metadataMigration.js")>()),
  readOrdinaryDepositFee: async () => 2n,
}))
vi.mock("../../src/services/migrationDeposit.js", () => ({
  migrationSipaCoordinates: () => ({ day: 1, nonce: ++chain.next }),
  resolveMigrationDeposit: chain.resolveDeposit,
  migrationDirectCommitment: async (_c: unknown, day: number, nonce: number) => ({
    recipientCommitment: commitment(day, nonce),
    sharedSecret: BigInt(day * 1000 + nonce),
  }),
  migrationDepositCalls: chain.depositCalls,
  migrationDirectAnnouncementCalls: async (
    _c: unknown,
    day: number,
    nonce: number,
    recipientCommitment: string,
  ) => [{ announce: recipientCommitment, day, nonce }],
}))
vi.mock("../../src/oxide/frozenRefundTip.js", () => ({ quoteFrozenRefundTip: chain.quoteTip }))
vi.mock("@oxide/oxide-client/broadcaster_calls.js", () => ({
  broadcastL1Operation: (_b: unknown, operation: unknown) => ({
    request: async () => {
      chain.broadcastOperations.push(operation)
      return { calls: [{ broadcast: true }] }
    },
  }),
}))
vi.mock("../../src/feePaymentMethod/claimSponsoredCall.js", () => ({
  buildClaimSponsorPayload: async (o: { innerCalls: unknown[] }) => ({ innerCalls: o.innerCalls }),
}))
vi.mock("../../src/feePaymentMethod/claimFpcBatchGas.js", () => ({
  claimFpcSponsoredFee: () => ({}),
}))

const {
  FrozenMetadataMigrationSource,
  MigrationSubsidyNotReadyError,
  MIGRATION_RESEND_AFTER_MS,
  MAX_MIGRATION_RESENDS,
} = await import("../../src/services/FrozenMetadataMigrationSource.js")
const { StalePlanError } = await import("../../src/services/metadataMigration.js")

const addr = (byte: string) => `0x${byte.repeat(20)}` as `0x${string}`
const OWNER = addr("0a")
const ROUTE = {
  executor: addr("e1"),
  subsidy: addr("5b"),
  payoutToken: addr("da"),
  sourcePortal: addr("51"),
  destinationPortal: addr("de"),
  operationExecutor: addr("0e"),
}

type Candidate = { id: string; amount: string; kind: "frozen-deposit" | "note" }

const deposit = (id: string, amount = 1_000n): Candidate => ({
  id,
  amount: String(amount),
  kind: "frozen-deposit",
})

const note = (id: string, amount = 1_000n): Candidate => ({
  id,
  amount: String(amount),
  kind: "note",
})

function fixture(
  o: {
    minimumMigrated?: bigint
    claimed?: boolean
    candidates?: Candidate[]
    destinationCap?: bigint
  } = {},
) {
  const candidates = o.candidates ?? [deposit("a"), deposit("b"), deposit("c", 150n)]
  const saved = new Map<string, MigrationFundingBatch>()
  const spent = new Set<string>()
  const build = vi.fn(async ({ ids }: { ids: string[] }, recipient: unknown, tip: bigint) => ({
    amount: ids.reduce((sum, id) => sum + BigInt(candidates.find((c) => c.id === id)!.amount), 0n),
    // Each proof differs, as a real rebuild's does.
    operation: {
      target: EthAddress.fromString(ROUTE.subsidy),
      payoutToken: EthAddress.fromString(ROUTE.payoutToken),
      calldata: Buffer.from(`1234${String(build.mock.calls.length).padStart(4, "0")}`, "hex"),
      condition: L1OperationCondition.immediate(),
      recipient,
      tip,
    },
  }))
  const assertMigrationReady = vi.fn(async () => {})
  const runtime = {
    identity: "frozen",
    migration: ROUTE,
    validate: async () => {},
    candidates: vi.fn(async () => ({
      maxNotesPerBatch: 2,
      maxBatchAmount: 10_000n,
      candidates: candidates.filter((c) => !spent.has(c.id)),
    })),
    build,
    refunded: vi.fn(async (ids: string[]) => ids.every((id) => spent.has(id))),
    assertMigrationReady,
    minimumMigratedAmount: vi.fn(async (_opts?: { fresh?: boolean }) => o.minimumMigrated ?? 0n),
  }
  const sendTx = vi.fn(
    async (_payload: unknown, opts: { onTxHash(hash: string): Promise<void> }) => {
      await opts.onTxHash(`0x${String(sendTx.mock.calls.length).padStart(64, "0")}`)
    },
  )
  const call = vi.fn(async () => ({}))
  const readContract = vi.fn(async (_: { functionName: string }) => o.destinationCap ?? 10n ** 30n)
  const client = { getBlockNumber: async () => 40n, call, readContract }
  const directDepositClaimed = vi.fn(async () => o.claimed ?? true)
  const options = {
    received: vi.fn(async () => false),
    runtime,
    owner: OWNER,
    destinationAsset: addr("55"),
    destination: { portal: ROUTE.destinationPortal, factory: "0x01", rollupVersion: 5n },
    registered: { user: AztecAddress.ZERO, policy: {} },
    client,
    wallet: {
      node: { getTxReceipt: async () => ({ executionResult: TxExecutionResult.SUCCESS }) },
      sendTx,
    },
    batches: {
      get: async (id: string) => saved.get(id),
      set: async (id: string, batch: MigrationFundingBatch) => {
        saved.set(id, structuredClone(batch))
      },
    },
    directDepositClaimed,
  } as never
  /** A source over the same saved batches whose destination publishes `route`, or none. */
  const make = (route: typeof ROUTE | null = ROUTE) =>
    new FrozenMetadataMigrationSource({
      ...(options as object),
      runtime: { ...runtime, migration: route ?? undefined },
    } as never)
  return {
    make,
    saved,
    build,
    sendTx,
    runtime,
    spent,
    call,
    client,
    readContract,
    options: o,
    directDepositClaimed,
    assertMigrationReady,
  }
}

beforeEach(() => {
  vi.restoreAllMocks()
  chain.resolveDeposit.mockClear()
  chain.next = 0
  chain.quoteTip.mockReset()
  chain.depositCalls.mockClear()
  chain.broadcastOperations = []
})

describe("a source on the migration executor route", () => {
  it("moves only funds, and never funds a metadata SIPA", async () => {
    const f = fixture()
    const source = f.make()
    expect(source.fundsOnly).toBe(true)
    await expect(source.prepare(addr("33"), 3n)).rejects.toThrow("moves only funds")
    expect(f.build).not.toHaveBeenCalled()
  })

  it("saves each batch as a direct deposit under its commitment, with no tip and no SIPA", async () => {
    const f = fixture()
    await f.make().prepareRemaining(3n)

    expect(chain.quoteTip).not.toHaveBeenCalled()
    expect(chain.resolveDeposit).not.toHaveBeenCalled()
    const batches = [...f.saved.values()]
    expect(batches).toHaveLength(3)
    for (const [i, batch] of batches.entries()) {
      const nonce = i + 1
      expect(batch).toMatchObject({
        recipient: commitment(1, nonce),
        exitFee: "0",
        fromBlock: "40",
        approved: true,
        direct: {
          executor: ROUTE.executor,
          subsidy: ROUTE.subsidy,
          day: 1,
          nonce,
          recipientCommitment: commitment(1, nonce),
        },
      })
      expect(batch.day).toBeUndefined()
      expect(batch.nonce).toBeUndefined()
    }
    // The runtime proves each batch for its commitment with no tip.
    expect(f.build.mock.calls.map(([, recipient, tip]) => [recipient, tip])).toEqual(
      [1, 2, 3].map((nonce) => [{ recipientCommitment: commitment(1, nonce) }, 0n]),
    )
    // The proof is checked against the old portal the subsidy forwards to.
    expect(f.call).toHaveBeenCalledWith(
      expect.objectContaining({ account: OWNER, to: ROUTE.sourcePortal }),
    )
  })

  it("leaves a batch below the subsidy's minimum migrated amount on the source", async () => {
    const f = fixture({ minimumMigrated: 500n })
    const source = f.make()
    await source.prepareRemaining(3n)
    expect([...f.saved.values()].map((b) => b.sourceSelection)).toEqual([["a"], ["b"]])
    expect(await source.quote({ first: 3n, later: 3n })).toMatchObject({
      movable: 2_000n,
      stranded: 150n,
      tip: 0n,
    })
  })

  it("sends only the refund's broadcast, after a fresh readiness check", async () => {
    const f = fixture({ claimed: false })
    const source = f.make()
    await source.prepareRemaining(3n)
    await source.recoverRemaining()

    expect(f.sendTx).toHaveBeenCalledTimes(3)
    // The deposit's L2 announcement rides the refund's carrier, before its broadcast.
    expect(f.sendTx.mock.calls[0]![0]).toEqual({
      innerCalls: [{ announce: commitment(1, 1), day: 1, nonce: 1 }, { broadcast: true }],
    })
    expect(chain.depositCalls).not.toHaveBeenCalled()
    expect(f.assertMigrationReady).toHaveBeenCalledTimes(3)
    expect(f.assertMigrationReady).toHaveBeenCalledWith(
      { kind: "frozen-deposit", ids: ["a"] },
      1_000n,
    )
  })

  it("sends nothing while the subsidy would not pay, and surfaces its reasons", async () => {
    const f = fixture()
    const source = f.make()
    await source.prepareRemaining(3n)
    f.assertMigrationReady.mockRejectedValueOnce(
      new MigrationSubsidyNotReadyError([
        "The price feed answer is stale, so the subsidy pays nothing.",
      ]),
    )
    await expect(source.recoverRemaining()).rejects.toThrow(
      "Price data is out of date. Try again later.",
    )
    expect(f.sendTx).not.toHaveBeenCalled()
  })

  it("settles a batch on the rail's claim alone, and marks it received, with no log read", async () => {
    const f = fixture({ claimed: false })
    const source = f.make()
    await source.prepareRemaining(3n)
    await source.recoverRemaining()
    for (const id of ["a", "b", "c"]) f.spent.add(id)

    await source.reconcileRemaining()
    expect(await source.remainingComplete()).toBe(false)
    expect(f.directDepositClaimed).toHaveBeenCalledWith(commitment(1, 1))
    expect([...f.saved.values()].every((b) => b.refunded && !b.received)).toBe(true)

    f.directDepositClaimed.mockResolvedValue(true)
    f.runtime.refunded.mockClear()
    await source.reconcileRemaining()
    expect([...f.saved.values()].every((b) => b.refunded && b.received)).toBe(true)
    expect(await source.remainingComplete()).toBe(true)
    // The client has no getLogs: settlement reads no L1 log.
    expect(f.client).not.toHaveProperty("getLogs")
  })

  it("takes the rail's claim as the refund, without reading its nullifier", async () => {
    const f = fixture({ claimed: false })
    const source = f.make()
    await source.prepareRemaining(3n)
    await source.recoverRemaining()
    for (const id of ["a", "b", "c"]) f.spent.add(id)
    f.directDepositClaimed.mockResolvedValue(true)
    f.runtime.refunded.mockClear()

    await source.reconcileRemaining()
    expect(f.runtime.refunded).not.toHaveBeenCalled()
    expect([...f.saved.values()].every((b) => b.refunded && b.received)).toBe(true)
    expect(await source.remainingComplete()).toBe(true)
  })

  it("never settles a batch the rail has not claimed", async () => {
    const f = fixture({ claimed: false })
    const source = f.make()
    await source.prepareRemaining(3n)
    await source.recoverRemaining()

    await source.reconcileRemaining()
    expect([...f.saved.values()].some((b) => b.received)).toBe(false)
    expect(await source.remainingComplete()).toBe(false)
  })

  it("pays no deposit fee and takes the subsidy's floor as its only minimum", async () => {
    expect(await fixture().make().depositTerms()).toEqual({ fee: 0n, minimum: 1n })
    expect(await fixture({ minimumMigrated: 500n }).make().depositTerms()).toEqual({
      fee: 0n,
      minimum: 500n,
    })
  })

  it("moves and completes amounts below the SIPA fee's minimum", async () => {
    // The ordinary deposit fee is 2, so a SIPA batch needs at least 3; a direct one needs 1.
    const f = fixture({ candidates: [deposit("x", 2n), deposit("y", 1n)], claimed: false })
    const source = f.make()
    expect(await source.movable(3n)).toBe(true)
    expect(await source.quote({ first: 3n, later: 3n })).toMatchObject({
      movable: 3n,
      stranded: 0n,
      batches: 2,
      tip: 0n,
    })

    await source.prepareRemaining(3n, { depositFee: 0n })
    expect([...f.saved.values()].map((b) => [b.sourceSelection, b.depositFee])).toEqual([
      [["x"], "0"],
      [["y"], "0"],
    ])
    await source.recoverRemaining()
    for (const id of ["x", "y"]) f.spent.add(id)
    f.directDepositClaimed.mockResolvedValue(true)
    await source.reconcileRemaining()
    expect(await source.remainingComplete()).toBe(true)
  })

  it("keeps sent batches and re-plans unsent ones when the route changes between prepare and restore", async () => {
    const f = fixture()
    await f.make().prepareRemaining(3n)
    // remaining-0 was sent on the first route.
    f.saved.set("remaining-0", { ...f.saved.get("remaining-0")!, broadcastTx: "0x01", sentAt: 1 })
    const moved = { ...ROUTE, executor: addr("e2"), subsidy: addr("5c") }
    const next = f.make(moved)
    // The same binding: nothing halts the run.
    expect(next.identity).toBe(f.make().identity)
    await expect(next.restore("remaining-1", commitment(1, 2))).rejects.toBeInstanceOf(
      StalePlanError,
    )

    await next.prepareRemaining(3n)
    expect(f.saved.get("remaining-0")).toMatchObject({ broadcastTx: "0x01" })
    expect(f.saved.get("remaining-0")!.abandoned).toBeUndefined()
    expect(f.saved.get("remaining-1")!.abandoned).toBe(true)
    expect(f.saved.get("remaining-2")!.abandoned).toBe(true)
    const replanned = [...f.saved.entries()].filter(([id]) =>
      ["remaining-3", "remaining-4"].includes(id),
    )
    expect(replanned.map(([, b]) => [b.sourceSelection, b.direct?.subsidy])).toEqual([
      [["b"], moved.subsidy],
      [["c"], moved.subsidy],
    ])
  })

  it("re-plans unsent direct batches on the plain route once the route is gone", async () => {
    const f = fixture()
    await f.make().prepareRemaining(3n)
    chain.quoteTip.mockResolvedValue({ relayerTip: 1n, minPayout: 1n })
    const plain = f.make(null)
    expect(plain.fundsOnly).toBe(false)
    await plain.prepareRemaining(3n)

    const open = [...f.saved.values()].filter((b) => !b.abandoned)
    expect(open).toHaveLength(3)
    expect(open.every((b) => !b.direct && b.day === 1 && b.exitFee === "1")).toBe(true)
    expect(chain.resolveDeposit).toHaveBeenCalled()
  })

  it("abandons and re-plans a saved batch below a raised subsidy floor", async () => {
    const f = fixture()
    await f.make().prepareRemaining(3n)
    expect(f.saved.get("remaining-2")!.sourceSelection).toEqual(["c"])
    f.options.minimumMigrated = 500n
    await f.make().prepareRemaining(3n)

    expect(f.runtime.minimumMigratedAmount).toHaveBeenCalledWith({ fresh: true })
    expect(f.saved.get("remaining-2")!.abandoned).toBe(true)
    // c alone is below the floor now and stays on the source.
    expect([...f.saved.values()].filter((b) => !b.abandoned).map((b) => b.sourceSelection)).toEqual(
      [["a"], ["b"]],
    )
  })

  it("keeps each batch within the destination portal's per-transaction cap, read once", async () => {
    const f = fixture({ candidates: [note("n1"), note("n2")], destinationCap: 1_500n })
    const source = f.make()
    expect(await source.quote({ first: 3n, later: 3n })).toMatchObject({
      batches: 2,
      movable: 2_000n,
    })
    await source.prepareRemaining(3n)
    expect([...f.saved.values()].map((b) => b.sourceSelection)).toEqual([["n1"], ["n2"]])
    expect(f.readContract).toHaveBeenCalledTimes(1)
    expect(f.readContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: ROUTE.destinationPortal, functionName: "TX_AMOUNT_CAP" }),
    )
    // Without the destination cap both notes ride in one batch.
    const wide = fixture({ candidates: [note("n1"), note("n2")] })
    await wide.make().prepareRemaining(3n)
    expect([...wide.saved.values()].map((b) => b.sourceSelection)).toEqual([["n1", "n2"]])
  })

  it("sends a direct broadcast again once its refund is still unspent after the window", async () => {
    const f = fixture({ candidates: [deposit("a")], claimed: false })
    const source = f.make()
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000)
    await source.prepareRemaining(3n)
    await source.recoverRemaining()
    expect(f.sendTx).toHaveBeenCalledTimes(1)

    now.mockReturnValue(1_000 + MIGRATION_RESEND_AFTER_MS - 1)
    await source.recoverRemaining()
    expect(f.sendTx).toHaveBeenCalledTimes(1)

    now.mockReturnValue(1_000 + MIGRATION_RESEND_AFTER_MS)
    await source.recoverRemaining()
    expect(f.sendTx).toHaveBeenCalledTimes(2)
    expect(f.saved.get("remaining-0")).toMatchObject({
      resends: 1,
      resentAt: 1_000 + MIGRATION_RESEND_AFTER_MS,
      sentAt: 1_000,
      broadcastTx: `0x${"2".padStart(64, "0")}`,
    })
    // The window counts from the last send.
    await source.recoverRemaining()
    expect(f.sendTx).toHaveBeenCalledTimes(2)
  })

  it("sends again the identical operation and the same announcement, never a fresh proof", async () => {
    const f = fixture({ candidates: [deposit("a")], claimed: false })
    const source = f.make()
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000)
    await source.prepareRemaining(3n)
    await source.recoverRemaining()
    const builds = f.build.mock.calls.length
    now.mockReturnValue(1_000 + MIGRATION_RESEND_AFTER_MS)
    await source.recoverRemaining()

    expect(f.build).toHaveBeenCalledTimes(builds)
    const [first, again] = chain.broadcastOperations as BroadcastL1Operation[]
    expect(again!.calldata.equals(first!.calldata)).toBe(true)
    expect(computeL1OperationId(again!)).toBe(computeL1OperationId(first!))
    expect(f.sendTx.mock.calls[1]![0]).toEqual({
      innerCalls: [{ announce: commitment(1, 1), day: 1, nonce: 1 }, { broadcast: true }],
    })
    expect(f.saved.get("remaining-0")!.operation).toMatchObject({
      target: expect.stringMatching(new RegExp(ROUTE.subsidy, "i")),
      calldata: `0x${first!.calldata.toString("hex")}`,
    })
  })

  it("rebuilds the operation of a batch sent before operations were saved", async () => {
    const f = fixture({ candidates: [deposit("a")], claimed: false })
    const source = f.make()
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000)
    await source.prepareRemaining(3n)
    await source.recoverRemaining()
    const { operation: _, ...older } = f.saved.get("remaining-0")!
    f.saved.set("remaining-0", older)
    const builds = f.build.mock.calls.length
    now.mockReturnValue(1_000 + MIGRATION_RESEND_AFTER_MS)
    await f.make().recoverRemaining()
    expect(f.build).toHaveBeenCalledTimes(builds + 1)
    expect(f.sendTx).toHaveBeenCalledTimes(2)
  })

  it("sends a broadcast again at most a bounded number of times", async () => {
    const f = fixture({ candidates: [deposit("a")], claimed: false })
    const source = f.make()
    let t = 1_000
    vi.spyOn(Date, "now").mockImplementation(() => t)
    await source.prepareRemaining(3n)
    await source.recoverRemaining()
    for (let i = 0; i < MAX_MIGRATION_RESENDS + 2; i++) {
      t += MIGRATION_RESEND_AFTER_MS
      await source.recoverRemaining()
    }
    expect(f.sendTx).toHaveBeenCalledTimes(1 + MAX_MIGRATION_RESENDS)
  })

  it("never sends again a batch whose refund executed", async () => {
    const f = fixture({ candidates: [deposit("a")], claimed: false })
    const source = f.make()
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000)
    await source.prepareRemaining(3n)
    await source.recoverRemaining()
    f.spent.add("a")
    now.mockReturnValue(1_000 + 10 * MIGRATION_RESEND_AFTER_MS)
    await source.recoverRemaining()
    expect(f.sendTx).toHaveBeenCalledTimes(1)
    expect(f.saved.get("remaining-0")).toMatchObject({ refunded: true })
  })

  it("plans again a saved batch that is not on the current route", async () => {
    const f = fixture()
    f.saved.set("remaining-0", {
      binding: f.make().identity,
      recipient: commitment(1, 9),
      amount: "1000",
      exitFee: "0",
      sourceSelection: ["a"],
      sourceKind: "frozen-deposit",
      fromBlock: "1",
      direct: {
        executor: ROUTE.executor,
        subsidy: addr("01"),
        day: 1,
        nonce: 9,
        recipientCommitment: commitment(1, 9),
      },
    })
    await f.make().prepareRemaining(3n)

    expect(f.saved.get("remaining-0")!.abandoned).toBe(true)
    expect([...f.saved.values()].filter((b) => !b.abandoned).map((b) => b.sourceSelection)).toEqual(
      [["a"], ["b"], ["c"]],
    )
    await expect(f.make().restore("remaining-0", commitment(1, 9))).rejects.toBeInstanceOf(
      StalePlanError,
    )
  })
})
