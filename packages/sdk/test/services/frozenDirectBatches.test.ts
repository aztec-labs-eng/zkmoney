import { beforeEach, describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { TxExecutionResult } from "@aztec-labs/stdlib/tx"
import type { MigrationFundingBatch } from "@obsidion/core/types"

const commitment = (day: number, nonce: number) =>
  `0x${String(day * 1000 + nonce).padStart(64, "0")}` as `0x${string}`

const chain = vi.hoisted(() => ({
  next: 0,
  quoteTip: vi.fn(),
  depositCalls: vi.fn(async () => [{ sipa: true }]),
  broadcastOperations: [] as unknown[],
}))
vi.mock("../../src/services/metadataMigration.js", async (original) => ({
  ...(await original<typeof import("../../src/services/metadataMigration.js")>()),
  readOrdinaryDepositFee: async () => 2n,
}))
vi.mock("../../src/services/migrationDeposit.js", () => ({
  migrationSipaCoordinates: () => ({ day: 1, nonce: ++chain.next }),
  resolveMigrationDeposit: async () => {
    throw new Error("A direct batch resolves no SIPA")
  },
  migrationDirectCommitment: async (_c: unknown, day: number, nonce: number) => ({
    recipientCommitment: commitment(day, nonce),
    sharedSecret: BigInt(day * 1000 + nonce),
  }),
  migrationDepositCalls: chain.depositCalls,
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

const { FrozenMetadataMigrationSource, MigrationSubsidyNotReadyError } = await import(
  "../../src/services/FrozenMetadataMigrationSource.js"
)
const { StalePlanError } = await import("../../src/services/metadataMigration.js")

const addr = (byte: string) => `0x${byte.repeat(20)}` as `0x${string}`
const OWNER = addr("0a")
const ROUTE = {
  executor: addr("e1"),
  subsidy: addr("5b"),
  payoutToken: addr("da"),
  sourcePortal: addr("51"),
  destinationPortal: addr("de"),
}

const deposit = (id: string, amount = 1_000n) => ({
  id,
  amount: String(amount),
  kind: "frozen-deposit" as const,
})

function fixture(o: { minimumMigrated?: bigint; claimed?: boolean } = {}) {
  const candidates = [deposit("a"), deposit("b"), deposit("c", 150n)]
  const saved = new Map<string, MigrationFundingBatch>()
  const spent = new Set<string>()
  const build = vi.fn(async ({ ids }: { ids: string[] }, recipient: unknown, tip: bigint) => ({
    amount: ids.reduce((sum, id) => sum + BigInt(candidates.find((c) => c.id === id)!.amount), 0n),
    operation: {
      target: ROUTE.subsidy,
      payoutToken: ROUTE.payoutToken,
      calldata: Buffer.from("1234", "hex"),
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
    minimumMigratedAmount: async () => o.minimumMigrated ?? 0n,
  }
  const sendTx = vi.fn(
    async (_payload: unknown, opts: { onTxHash(hash: string): Promise<void> }) => {
      await opts.onTxHash(`0x${String(sendTx.mock.calls.length).padStart(64, "0")}`)
    },
  )
  const call = vi.fn(async () => ({}))
  const client = { getBlockNumber: async () => 40n, call }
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
  const make = () => new FrozenMetadataMigrationSource(options)
  return {
    make,
    saved,
    build,
    sendTx,
    runtime,
    spent,
    call,
    client,
    directDepositClaimed,
    assertMigrationReady,
  }
}

beforeEach(() => {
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
    expect(f.sendTx.mock.calls[0]![0]).toEqual({ innerCalls: [{ broadcast: true }] })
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
    await expect(source.recoverRemaining()).rejects.toThrow("The price feed answer is stale")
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
