/**
 * The session's operation tasks. The settle pass keeps a 10 s pace while visible; the sweep runs
 * once per session and ends only what started by the time the tab became the active tab: anything
 * later is this tab's own. Both wait for the wallet; the proving marks run from the start.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ProvingStage } from "@obsidion/core/types"
import {
  createOperations,
  createPayDetails,
  createSplits,
  createWithdrawals,
  memoryBackend,
  memoryStore,
  openDatabase,
  startRuntime,
  withdrawalRecord,
  type OnNetwork,
  type ProvingProgress,
  type WithdrawalBurnFields,
} from "@obsidion/front-core/headless"
import {
  interruptedSweep,
  operationsSettle,
  provingMarks,
  recoverInterrupted,
} from "../../../src/flows/operations/operationsTasks"
import { later, periodicSteps, sessions, table } from "../../../../front-core/test/engine/taskTable"
import {
  seededRotations,
  signedRecord,
} from "../../../../front-core/test/__test-helpers__/backupRotation"

const db = openDatabase(memoryBackend())
const ends: (() => void)[] = []

/** A session's operations and withdrawals over memory. */
function openStores() {
  const db = openDatabase(memoryBackend())
  const now = () => Date.now()
  return { operations: createOperations({ db, now }), withdrawals: createWithdrawals({ db, now }) }
}
let stores = openStores()
beforeEach(() => {
  stores = openStores()
})
const testOperations = () => stores.operations
const operationRecord = (operationId: string) =>
  stores.operations.view.get().records.find((r) => r.operationId === operationId)
afterEach(() => {
  for (const end of ends.splice(0)) end()
  vi.useRealTimers()
})

/** Sessions over one task and a wallet the test makes ready. */
function harness() {
  const wallet = later<{ node: never }>("wallet")
  const h = sessions(startRuntime)
  ends.push(h.end)
  return { ...h, wallet: wallet.service, ready: () => wallet.ready({ node: "node" as never }) }
}

it("settles sent operations once the wallet is ready, every 10 s while visible, at once on show", async () => {
  vi.useFakeTimers()
  const resolveSent = vi.fn(async () => {})
  const h = harness()
  h.tasks.push(operationsSettle({ wallet: h.wallet, operations: { resolveSent } }))
  await table(periodicSteps(h, h.ready, 10_000), () => resolveSent.mock.calls.length)
  expect(resolveSent).toHaveBeenLastCalledWith("node")
})

it("sweeps once the wallet is ready, up to when the tab became active, and once per session", async () => {
  const store = testOperations()
  const begin = async (operationId: string, startedAt: number) => {
    await store.begin({ operationId, flow: "send", summary: "$5" }, startedAt)
    await store.apply(operationId, { type: "proving", at: startedAt })
  }
  await begin("before", 4_000)
  await begin("after", 6_000)
  const states = () =>
    Object.fromEntries(store.view.get().records.map((r) => [r.operationId, r.state]))
  const h = harness()
  h.tasks.push(
    interruptedSweep({
      wallet: h.wallet,
      withdrawals: createWithdrawals({ db, now: () => Date.now() }),
      operations: store,
      backupRotations: null,
      splits: null,
      payDetails: null,
      activeSince: () => 5_000,
      now: () => Date.now(),
    }),
  )
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10))
  h.start()
  await settle()
  expect(states()).toEqual({ before: "local", after: "local" })

  h.ready()
  await vi.waitFor(() => expect(states()).toEqual({ before: "failed", after: "local" }))

  await begin("later", 4_500)
  h.hide()
  h.show()
  h.stop()
  await settle()
  expect(states().later).toBe("local")

  h.start()
  await vi.waitFor(() => expect(states().later).toBe("failed"))
  expect(states().after).toBe("local")
})

it("marks an operation proving from its prover stage while the page is hidden, but no stage it found", async () => {
  const store = testOperations()
  await store.begin({ operationId: "found", flow: "send", summary: "$5" })
  await store.begin({ operationId: "hidden", flow: "send", summary: "$5" })
  const stage = (at: number) => ({ stage: ProvingStage.Proving, at })
  const progress = memoryStore<ProvingProgress>({
    stages: { found: stage(1_000) },
    signing: { started: 0, ended: 0, failed: false },
    waitingForLastSend: false,
  })
  const h = sessions(startRuntime)
  ends.push(h.end)
  h.tasks.push(provingMarks(progress.readonly, store))
  h.hide()
  h.start()
  progress.update((p) => ({ ...p, stages: { ...p.stages, hidden: stage(2_000) } }))
  const startedAt = (id: string) =>
    store.view.get().records.find((r) => r.operationId === id)?.provingStartedAt
  await vi.waitFor(() => expect(startedAt("hidden")).toBe(2_000))
  expect(startedAt("found")).toBeUndefined()
})

describe("recoverInterrupted", () => {
  const activeSince = 10_000
  const now = 20_000
  const hash = `0x${"ab".repeat(32)}`
  const sweepStores = () => ({
    withdrawals: stores.withdrawals,
    operations: testOperations(),
    backupRotations: null,
    splits: null,
    payDetails: null,
  })

  /** A withdrawal that started before this tab became active, sent when it holds `l2TxHash`. */
  const seedWithdrawal = (localId: string, l2TxHash?: string) => {
    const seed = withdrawalRecord({
      localId,
      networkId: "0xnet",
      recipient: `0x${"22".repeat(20)}`,
      recipientProvenance: "saved-recipient",
      amount: "12.1",
      tokenSymbol: "DAI",
      phase: "submitting",
      startTime: activeSince - 5_000,
      ...(l2TxHash ? { l2TxHash } : {}),
    } as OnNetwork<WithdrawalBurnFields>)
    return stores.withdrawals.create(seed)
  }

  it("fails a withdrawal a reload cut off before submit, and keeps one that was sent", async () => {
    await seedWithdrawal("cut-off")
    await seedWithdrawal("sent", hash)
    await recoverInterrupted(sweepStores(), activeSince, now)
    expect((await stores.withdrawals.get("cut-off"))?.phase).toBe("failed")
    expect((await stores.withdrawals.get("sent"))?.phase).toBe("submitting")
  })

  it("fails every operation from before this tab became active, never this tab's", async () => {
    const ops = testOperations()
    await ops.begin({ operationId: "old", flow: "send", summary: "$1" }, activeSince - 1)
    await ops.apply("old", { type: "proving", at: Date.now() })
    ops.release("old")
    await ops.begin(
      { operationId: "other-scope", flow: "paylink-claim", summary: "$1" },
      activeSince - 1,
    )
    await ops.apply("other-scope", { type: "proving", at: Date.now() })
    ops.release("other-scope")
    await ops.begin({ operationId: "never-proved", flow: "send", summary: "$1" }, activeSince - 1)
    ops.release("never-proved")
    await ops.begin({ operationId: "new", flow: "send", summary: "$1" }, activeSince + 1)
    await recoverInterrupted(sweepStores(), activeSince, now)
    expect(operationRecord("old")).toMatchObject({ state: "failed", cause: "interrupted" })
    expect(operationRecord("other-scope")).toMatchObject({ state: "failed", cause: "interrupted" })
    expect(operationRecord("never-proved")).toBeUndefined()
    expect(operationRecord("new")?.state).toBe("local")
  })

  /** A backup move's Operation that settled at `now`, past retention 31 days later. */
  const settledMove = async (operationId: string) => {
    const ops = testOperations()
    await ops.begin({ operationId, flow: "backup-move", summary: "" }, activeSince + 1)
    await ops.apply(operationId, { type: "sent", txHash: hash })
    await ops.apply(operationId, { type: "settled", txHash: hash, at: now })
    ops.release(operationId)
  }
  const pastRetention = now + 31 * 24 * 60 * 60 * 1000

  it("keeps a settled backup move past retention while a send waits on its checkpoint, and sweeps one no send names", async () => {
    await settledMove("held")
    await settledMove("free")
    const backupRotations = seededRotations(openDatabase(memoryBackend()))
    const chunk = { token: "tok", amount: "5", operationId: "held", expiresAtMs: now }
    await backupRotations.put(
      signedRecord("rerooted", {
        move: {
          runs: [
            {
              plannedAt: 1,
              m: 1,
              depositBound: false,
              chunks: [{ ...chunk, inclusion: { blockNumber: 9, blockHash: "0xb9" } }],
            },
          ],
        },
      }),
    )
    await recoverInterrupted({ ...sweepStores(), backupRotations }, activeSince, pastRetention)
    expect(operationRecord("held")?.state).toBe("settled")
    expect(operationRecord("free")).toBeUndefined()
  })

  /** A link publish's Operation, handed off, that ended `state` at `now`. */
  const endedPublish = async (operationId: string, state: "failed" | "settled") => {
    const ops = testOperations()
    await ops.begin({ operationId, flow: "split", summary: "" }, activeSince + 1)
    await ops.apply(operationId, { type: "handedOff", at: activeSince + 1 })
    await ops.apply(
      operationId,
      state === "failed"
        ? { type: "failed", failure: { code: "unknown" }, at: now }
        : { type: "settled", txHash: hash, at: now },
    )
    ops.release(operationId)
  }

  it("keeps a failed publish past retention while its split or pay details name it, and sweeps the rest", async () => {
    await endedPublish("split-failed", "failed")
    await endedPublish("details-failed", "failed")
    await endedPublish("split-settled", "settled")
    await endedPublish("replaced", "failed")
    const linkDb = openDatabase(memoryBackend())
    const splits = createSplits({ db: linkDb })
    const payDetails = createPayDetails({ db: linkDb })
    const split = {
      createdAt: 0,
      note: "",
      token: { address: "0x" + "aa".repeat(32), decimals: 6, symbol: "USDC" },
      requester: { tag: "joe" },
      mineAtomic: 0n,
      shares: [],
      cancelled: false,
    }
    await splits.apply({
      type: "saved",
      index: 0,
      version: 1,
      operationId: "split-failed",
      ...split,
    })
    await splits.apply({
      type: "saved",
      index: 1,
      version: 1,
      operationId: "split-settled",
      ...split,
    })
    await payDetails.apply({
      type: "saved",
      version: 1,
      operationId: "details-failed",
      lastId: 0,
      methods: [],
    })
    await recoverInterrupted({ ...sweepStores(), splits, payDetails }, activeSince, pastRetention)
    expect(operationRecord("split-failed")?.state).toBe("failed")
    expect(operationRecord("details-failed")?.state).toBe("failed")
    expect(operationRecord("split-settled")).toBeUndefined()
    expect(operationRecord("replaced")).toBeUndefined()
  })

  it.each([
    { read: "fails", fails: true },
    { read: "succeeds", fails: false },
  ])(
    "ends what an earlier tab cut off when the rotations' read $read, keeping every Operation past retention only when it fails",
    async ({ fails }) => {
      vi.spyOn(console, "warn").mockImplementation(() => {})
      await settledMove("settled")
      const ops = testOperations()
      await ops.begin({ operationId: "cut-off", flow: "send", summary: "$1" }, activeSince - 1)
      await ops.apply("cut-off", { type: "proving", at: activeSince - 1 })
      ops.release("cut-off")
      await seedWithdrawal("cut-off")
      const backend = memoryBackend()
      backend.failing.reads = fails
      const backupRotations = seededRotations(openDatabase(backend))
      await recoverInterrupted({ ...sweepStores(), backupRotations }, activeSince, pastRetention)
      expect(operationRecord("settled")?.state).toBe(fails ? "settled" : undefined)
      expect(operationRecord("cut-off")).toMatchObject({ state: "failed", cause: "interrupted" })
      expect((await stores.withdrawals.get("cut-off"))?.phase).toBe("failed")
    },
  )
})
