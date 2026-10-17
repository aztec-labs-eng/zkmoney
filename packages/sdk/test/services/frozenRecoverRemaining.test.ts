import { beforeEach, describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { TxExecutionResult } from "@aztec/stdlib/tx"
import { WITHDRAW_RELAYER_TIP as TIP } from "@obsidion/core/constants"
import type { MigrationFundingBatch } from "@obsidion/core/types"

const chain = vi.hoisted(() => ({
  draws: [] as { day: number; nonce: number }[],
  next: 0,
  received: vi.fn(async () => false),
}))
vi.mock("../../src/services/metadataMigration.js", async (original) => ({
  ...(await original<typeof import("../../src/services/metadataMigration.js")>()),
  readOrdinaryDepositFee: async () => 2n,
}))
vi.mock("../../src/services/migrationDeposit.js", () => ({
  migrationSipaCoordinates: () => chain.draws.shift() ?? { day: 1, nonce: ++chain.next },
  resolveMigrationDeposit: async (_c: unknown, day: number, nonce: number) => ({
    sipaAddress: `0x${String(day * 1000 + nonce).padStart(40, "0")}`,
    resolution: { messageSecret: { day, nonce } },
  }),
  migrationDepositCalls: async () => [],
}))
vi.mock("@oxide/oxide-client/broadcaster_calls.js", () => ({
  broadcastL1Operation: () => ({ request: async () => ({ calls: [] }) }),
}))
vi.mock("../../src/feePaymentMethod/claimSponsoredCall.js", () => ({
  buildClaimSponsorPayload: async () => ({}),
}))
vi.mock("../../src/feePaymentMethod/claimFpcBatchGas.js", () => ({
  claimFpcSponsoredFee: () => ({}),
}))

const { FrozenMetadataMigrationSource } = await import(
  "../../src/services/FrozenMetadataMigrationSource.js"
)
const { ApprovalNeededError } = await import("../../src/services/metadataMigration.js")

const deposit = (id: string, amount = 20n * TIP) => ({
  id,
  amount: String(amount),
  kind: "frozen-deposit" as const,
})

function fixture(
  candidates: { id: string; amount: string; kind: "note" | "frozen-deposit" }[] = [
    deposit("a"),
    deposit("b"),
    deposit("c"),
  ],
  hooks: { confirmBalance?(): Promise<boolean>; holdingsChanged?(): Promise<boolean> } = {},
) {
  const saved = new Map<string, MigrationFundingBatch>()
  const order: string[] = []
  const spent = new Set<string>()
  const build = vi.fn(async ({ ids }: { ids: string[] }, recipient: string) => {
    order.push(`build ${ids.join(",")} after ${saved.size} saved`)
    return {
      amount: ids.reduce(
        (sum, id) => sum + BigInt(candidates.find((c) => c.id === id)!.amount),
        0n,
      ),
      operation: { target: recipient, payoutToken: recipient, calldata: "0x1234" as const },
    }
  })
  const sendTx = vi.fn(
    async (_payload: unknown, opts: { onTxHash(hash: string): Promise<void> }) => {
      await opts.onTxHash(`0x${String(sendTx.mock.calls.length).padStart(64, "0")}`)
    },
  )
  const receipt = vi.fn(async () => ({ executionResult: TxExecutionResult.SUCCESS }))
  const runtime = {
    identity: "frozen",
    validate: async () => {},
    candidates: vi.fn(async () => ({
      maxNotesPerBatch: 2,
      maxBatchAmount: 1000n * TIP,
      candidates: candidates.filter((c) => !spent.has(c.id)),
      waiting: 7n,
    })),
    build,
    refunded: vi.fn(async (ids: string[]) => ids.every((id) => spent.has(id))),
  }
  const options = {
    received: chain.received,
    ...hooks,
    runtime,
    destinationAsset: "0x0000000000000000000000000000000000000001",
    destination: { portal: "0x01", factory: "0x01", rollupVersion: 5n },
    registered: { user: AztecAddress.ZERO, policy: {} },
    client: { getBlockNumber: async () => 1n, call: async () => ({}) },
    wallet: { node: { getTxReceipt: receipt }, sendTx },
    batches: {
      get: async (id: string) => saved.get(id),
      set: async (id: string, batch: MigrationFundingBatch) => {
        saved.set(id, structuredClone(batch))
      },
    },
  } as never
  const make = () => new FrozenMetadataMigrationSource(options)
  return { make, saved, order, build, sendTx, receipt, runtime, spent, candidates }
}

beforeEach(() => {
  chain.draws = []
  chain.next = 0
  chain.received.mockReset()
  chain.received.mockResolvedValue(false)
})

describe("proving every later batch up front", () => {
  it("saves every batch with its coordinates before any approval, then proves each", async () => {
    const f = fixture()

    await f.make().prepareRemaining(3n)

    expect(f.order).toEqual([
      "build a after 3 saved",
      "build b after 3 saved",
      "build c after 3 saved",
    ])
    expect([...f.saved.values()].every((b) => b.approved && b.day !== undefined)).toBe(true)
  })

  it("resumes a refused approval with the same batches, unapproved ones first", async () => {
    const f = fixture()
    f.build.mockImplementationOnce(async ({ ids }: { ids: string[] }) => {
      f.order.push(`refused ${ids.join(",")}`)
      throw new Error("The operation either timed out or was not allowed")
    })
    await expect(f.make().prepareRemaining(3n)).rejects.toThrow("not allowed")
    const recipients = [...f.saved.values()].map((b) => b.recipient)
    f.order.length = 0

    await f.make().prepareRemaining(3n)

    expect([...f.saved.values()].map((b) => b.recipient)).toEqual(recipients)
    expect(f.order.map((o) => o.split(" ")[1])).toEqual(["a", "b", "c"])
    expect(chain.next).toBe(3)
  })

  it("rebuilds approved batches after the ones still to approve", async () => {
    const f = fixture()
    await f.make().prepareRemaining(3n)
    const b = f.saved.get("remaining-1")!
    f.saved.set("remaining-1", { ...b, approved: undefined })
    f.order.length = 0

    await f.make().prepareRemaining(3n)

    expect(f.order.map((o) => o.split(" ")[1])).toEqual(["b", "a", "c"])
  })

  it("draws again when coordinates collide with a saved batch's", async () => {
    const f = fixture([deposit("a"), deposit("b")])
    chain.draws = [
      { day: 1, nonce: 7 },
      { day: 1, nonce: 7 },
      { day: 1, nonce: 8 },
    ]

    await f.make().prepareRemaining(3n)

    expect([...f.saved.values()].map((b) => b.nonce)).toEqual([7, 8])
  })

  it("leaves out the first batch's selection", async () => {
    const f = fixture()
    const source = f.make()
    const first = await source.prepare("0x0000000000000000000000000000000000000009", 3n)

    await source.prepareRemaining(3n, { exclude: first.id })

    const later = [...f.saved.entries()].filter(([id]) => id.startsWith("remaining-"))
    expect(later.map(([, b]) => b.sourceSelection)).toEqual([["b"], ["c"]])
  })

  it("abandons a planned batch whose funds were refunded elsewhere", async () => {
    const f = fixture()
    await f.make().prepareRemaining(3n)
    f.saved.set("remaining-1", { ...f.saved.get("remaining-1")!, approved: undefined })
    f.spent.add("b")

    await f.make().prepareRemaining(3n)

    expect(f.saved.get("remaining-1")).toMatchObject({ abandoned: true })
    expect([...f.saved.keys()]).toEqual(["remaining-0", "remaining-1", "remaining-2"])
  })
})

describe("keeping saved batches disjoint and complete", () => {
  const note = (id: string) => ({ id, amount: String(20n * TIP), kind: "note" as const })

  it("plans again what is left of a batch whose selection lost an id", async () => {
    const f = fixture([note("n1"), note("n2")])
    await f.make().prepareRemaining(3n)
    expect(f.saved.get("remaining-0")!.sourceSelection).toEqual(["n1", "n2"])
    f.saved.set("remaining-0", { ...f.saved.get("remaining-0")!, approved: undefined })
    f.spent.add("n1")
    const progress: [number, number][] = []

    await f.make().prepareRemaining(3n, {
      onApproval: async (approved, total) => void progress.push([approved, total]),
    })

    expect(f.saved.get("remaining-0")).toMatchObject({ abandoned: true })
    expect(f.saved.get("remaining-1")).toMatchObject({ sourceSelection: ["n2"], approved: true })
    expect(progress).toEqual([
      [0, 1],
      [1, 1],
    ])
  })

  it("reports progress before the first approval, again once a batch is abandoned, and zero when none is open", async () => {
    const f = fixture([deposit("a"), deposit("b")])
    const progress: [number, number][] = []
    const onApproval = async (approved: number, total: number) =>
      void progress.push([approved, total])
    vi.mocked(f.runtime.refunded).mockImplementation(
      async (ids: string[]) => progress.length > 0 && ids.includes("b"),
    )

    await f.make().prepareRemaining(3n, { onApproval })
    expect(progress).toEqual([
      [0, 2],
      [1, 2],
      [1, 1],
    ])

    progress.length = 0
    const empty = fixture([])
    await empty.make().prepareRemaining(3n, { onApproval })
    expect(progress).toEqual([[0, 0]])
  })

  it("plans again a saved batch that overlaps a replaced first batch", async () => {
    const f = fixture()
    await f.make().prepareRemaining(3n)
    const source = f.make()
    // The first batch was replaced by "a", which remaining-0 had already reserved.
    const first = await source.prepare("0x0000000000000000000000000000000000000009", 3n)
    expect(f.saved.get(first.id)!.sourceSelection).toEqual(["a"])

    await source.prepareRemaining(3n, { exclude: first.id })

    expect(f.saved.get("remaining-0")).toMatchObject({ abandoned: true })
    const live = [...f.saved.entries()].filter(
      ([id, b]) => id.startsWith("remaining-") && !b.abandoned,
    )
    expect(live.flatMap(([, b]) => b.sourceSelection)).toEqual(["b", "c"])
  })
})

describe("sending the planned batches", () => {
  it("sends every planned batch in one pass, without waiting for any refund", async () => {
    const f = fixture()
    const source = f.make()
    await source.prepareRemaining(3n)

    await source.recoverRemaining()

    expect(f.sendTx).toHaveBeenCalledTimes(3)
    expect([...f.saved.values()].every((b) => b.broadcastTx)).toBe(true)
    expect(await source.remainingSent()).toBe(true)
    expect(f.build).toHaveBeenCalledTimes(3)
  })

  it("sends nothing more while an earlier saved carrier is not yet included", async () => {
    const f = fixture([deposit("a"), deposit("b")])
    await f.make().prepareRemaining(3n)
    f.saved.set("remaining-0", {
      ...f.saved.get("remaining-0")!,
      broadcastTx: `0x${"0a".repeat(32)}`,
    })
    f.receipt.mockResolvedValue({ executionResult: undefined } as never)

    await f.make().recoverRemaining()
    expect(f.sendTx).not.toHaveBeenCalled()

    f.receipt.mockResolvedValue({ executionResult: TxExecutionResult.SUCCESS })
    await f.make().recoverRemaining()
    expect(f.sendTx).toHaveBeenCalledOnce()
    expect(f.saved.get("remaining-1")!.broadcastTx).toBeDefined()
  })

  it("sends on past an earlier batch refunded on L1 whose carrier receipt is gone", async () => {
    const f = fixture([deposit("a"), deposit("b")])
    await f.make().prepareRemaining(3n)
    f.saved.set("remaining-0", {
      ...f.saved.get("remaining-0")!,
      broadcastTx: `0x${"0a".repeat(32)}`,
    })
    f.receipt.mockResolvedValue({ executionResult: undefined } as never)
    f.spent.add("a")

    await f.make().recoverRemaining()

    expect(f.saved.get("remaining-0")).toMatchObject({ refunded: true })
    expect(f.saved.get("remaining-1")!.broadcastTx).toBeDefined()
  })

  it("never plans a batch itself: uncovered funds wait for the user's approval", async () => {
    const f = fixture([deposit("late")])

    await expect(f.make().recoverRemaining()).rejects.toBeInstanceOf(ApprovalNeededError)

    expect(f.build).not.toHaveBeenCalled()
    expect(f.saved.size).toBe(0)
  })

  it("records no hash, so submits nothing, once cancelled while a batch is proven", async () => {
    const f = fixture([deposit("a")])
    await f.make().prepareRemaining(3n)
    const cancel = new AbortController()
    f.sendTx.mockImplementationOnce(async (_payload, opts) => {
      cancel.abort()
      await opts.onTxHash("0xproven")
    })

    await expect(f.make().recoverRemaining(cancel.signal)).rejects.toThrow()

    expect(f.saved.get("remaining-0")!.broadcastTx).toBeUndefined()
  })
})

describe("reconciling sent batches", () => {
  it("takes a spent refund nullifier as the refund, even after its carrier reverted", async () => {
    const f = fixture([deposit("a")])
    const source = f.make()
    await source.prepareRemaining(3n)
    await source.recoverRemaining()
    f.receipt.mockResolvedValue({ executionResult: TxExecutionResult.REVERTED })
    f.spent.add("a")
    const sends = f.sendTx.mock.calls.length

    await source.reconcileRemaining()
    chain.received.mockResolvedValue(true)
    await source.reconcileRemaining()

    expect(f.saved.get("remaining-0")).toMatchObject({ refunded: true, received: true })
    expect(f.sendTx).toHaveBeenCalledTimes(sends)
    expect(await source.remainingComplete()).toBe(true)
  })

  it("asks for the user's approval when funds reach the source after every batch arrived", async () => {
    const f = fixture([deposit("a")])
    const source = f.make()
    await source.prepareRemaining(3n)
    await source.recoverRemaining()
    f.spent.add("a")
    chain.received.mockResolvedValue(true)
    f.candidates.push(deposit("late"))
    const sends = f.sendTx.mock.calls.length

    await expect(source.reconcileRemaining()).rejects.toBeInstanceOf(ApprovalNeededError)

    expect(f.sendTx).toHaveBeenCalledTimes(sends)
  })

  it("reports a reverted carrier whose refund never executed", async () => {
    const f = fixture([deposit("a")])
    const source = f.make()
    await source.prepareRemaining(3n)
    await source.recoverRemaining()
    f.receipt.mockResolvedValue({ executionResult: TxExecutionResult.REVERTED })

    await expect(source.reconcileRemaining()).rejects.toThrow("reverted")
  })
})

describe("counting what the source holds", () => {
  it("counts every refundable fund and waiting deposit", async () => {
    const f = fixture([deposit("a"), deposit("dust", TIP)])

    expect(await f.make().holdings()).toBe(21n * TIP + 7n)
  })

  it("counts a sent batch until it is marked refunded, even once its refund leaves the source", async () => {
    const f = fixture([deposit("a"), deposit("b")])
    const source = f.make()
    await source.prepareRemaining(3n)
    await source.recoverRemaining()
    f.spent.add("a")

    expect(await source.holdings()).toBe(40n * TIP + 7n)
    await source.reconcileRemaining()
    f.spent.add("b")
    expect(f.saved.get("remaining-0")).toMatchObject({ refunded: true })
    expect(await source.holdings()).toBe(20n * TIP + 7n)
  })

  it("counts the first batch, once sent, until it is received", async () => {
    const f = fixture([deposit("a"), deposit("b")])
    const source = f.make()
    const first = (await source.prepare("0x0000000000000000000000000000000000000002", 3n)).id
    f.spent.add(f.saved.get(first)!.sourceSelection![0]!)

    expect(await source.holdings()).toBe(20n * TIP + 7n)
    expect(await source.holdings(async () => first)).toBe(40n * TIP + 7n)
    await source.received(first)
    expect(await source.holdings(async () => first)).toBe(20n * TIP + 7n)
  })

  // A run published and refunded while the source was read: the read must still count it.
  it("asks whether the first batch is sent only after reading the source", async () => {
    const f = fixture([deposit("a"), deposit("b")])
    const source = f.make()
    const first = (await source.prepare("0x0000000000000000000000000000000000000002", 3n)).id
    let sent = false
    const read = f.runtime.candidates.getMockImplementation()!
    f.runtime.candidates.mockImplementationOnce(async () => {
      const inventory = await read()
      sent = true
      f.spent.add(f.saved.get(first)!.sourceSelection![0]!)
      return { ...inventory, candidates: inventory.candidates.filter((c) => !f.spent.has(c.id)) }
    })

    expect(await source.holdings(async () => (sent ? first : undefined))).toBe(40n * TIP + 7n)
  })
})

describe("handing a batch to the balance", () => {
  it("reads the source again once a batch is marked refunded, before importing its deposit", async () => {
    const order: string[] = []
    const f = fixture([deposit("a")], {
      holdingsChanged: async () => {
        order.push(`holdings, refunded ${f.saved.get("remaining-0")?.refunded}`)
        return true
      },
    })
    chain.received.mockImplementation(async () => (order.push("import"), true))
    const source = f.make()
    await source.prepareRemaining(3n)
    await source.recoverRemaining()
    f.spent.add("a")
    order.length = 0

    await source.reconcileRemaining()
    await source.reconcileRemaining()

    expect(order).toEqual(["holdings, refunded true", "import"])
  })

  it("marks a batch received only once the balance shows its deposit", async () => {
    const confirmBalance = vi.fn(async () => false)
    const f = fixture([deposit("a")], { confirmBalance })
    const source = f.make()
    await source.prepareRemaining(3n)
    await source.recoverRemaining()
    f.spent.add("a")
    chain.received.mockResolvedValue(true)

    await source.reconcileRemaining()
    expect(f.saved.get("remaining-0")).toMatchObject({ refunded: true })
    expect(f.saved.get("remaining-0")?.received).toBeUndefined()

    confirmBalance.mockResolvedValue(true)
    await source.reconcileRemaining()
    expect(f.saved.get("remaining-0")).toMatchObject({ received: true })
  })

  // The SIPA processor may import the deposit first: the import is then a no-op that still succeeds.
  it("marks a batch received after the deposit was already imported elsewhere", async () => {
    const f = fixture([deposit("a")], { confirmBalance: async () => true })
    const source = f.make()
    await source.prepareRemaining(3n)
    await source.recoverRemaining()
    f.spent.add("a")
    chain.received.mockResolvedValue(true)

    await source.reconcileRemaining()

    expect(f.saved.get("remaining-0")).toMatchObject({ refunded: true, received: true })
  })

  it("stamps the first batch once the balance shows it, and only once", async () => {
    const confirmBalance = vi.fn(async () => false)
    const holdingsChanged = vi.fn(async () => true)
    const f = fixture([deposit("a")], { confirmBalance, holdingsChanged })
    const source = f.make()
    const first = (await source.prepare("0x0000000000000000000000000000000000000002", 3n)).id

    expect(await source.received(first)).toBe(false)
    expect(f.saved.get(first)?.received).toBeUndefined()
    confirmBalance.mockResolvedValue(true)
    expect(await source.received(first)).toBe(true)
    expect(await source.received(first)).toBe(true)

    expect(f.saved.get(first)).toMatchObject({ refunded: true, received: true })
    expect(confirmBalance).toHaveBeenCalledTimes(2)
    expect(holdingsChanged).toHaveBeenCalledTimes(1)
  })

  it("reads the source again on each reconcile until a read after a refund succeeds", async () => {
    const holdingsChanged = vi.fn(async () => true)
    const f = fixture([deposit("a")], { holdingsChanged })
    const source = f.make()
    await source.prepareRemaining(3n)
    await source.recoverRemaining()
    f.spent.add("a")
    holdingsChanged.mockClear()
    holdingsChanged.mockResolvedValue(false)

    await source.reconcileRemaining()
    holdingsChanged.mockResolvedValue(true)
    await source.reconcileRemaining()
    await source.reconcileRemaining()

    expect(holdingsChanged).toHaveBeenCalledTimes(2)
  })

  // A read that failed before a reload is owed by the next session's source too.
  it("reads the source again on a new session's first reconcile", async () => {
    const holdingsChanged = vi.fn(async () => true)
    const f = fixture([deposit("a")], { holdingsChanged })
    const source = f.make()
    await source.prepareRemaining(3n)
    await source.recoverRemaining()
    f.spent.add("a")
    await source.reconcileRemaining()
    holdingsChanged.mockClear()

    const next = f.make()
    await next.reconcileRemaining()
    await next.reconcileRemaining()

    expect(holdingsChanged).toHaveBeenCalledTimes(1)
  })
})
