import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { openDatabase } from "../../src/engine/store/database"
import { beforeEach, expect, it, vi } from "vitest"
import { TxStatus, TxExecutionResult } from "@aztec-labs/stdlib/tx"
import { ProvingStage } from "@obsidion/core/types"
import { createProver } from "../../src/engine/runtime/prover"
import { createWithdrawals, type Withdrawals } from "../../src/engine/withdrawals/withdrawals"
import { withdrawalMessageFacts } from "../../src/engine/withdrawals/withdrawalMessage"
import { withdrawalRecord } from "../../src/engine/withdrawals/withdrawalRecord"
import {
  revivePendingWithdrawal,
  stampWithdrawal,
  trackWithdrawalSubmission,
} from "../../src/engine/withdrawals/withdrawalTracker"
import { createOperations } from "../../src/engine/operations/operations"
import type { Database } from "../../src/engine/store/database"

const hash = `0x${"11".repeat(32)}` as const
const prover = createProver({ now: () => Date.now() })
/** The wallet's send reaching Mining with its hash, in its own turn. */
const mining = (operationId: string, txHash: string) =>
  prover.turn(async (progress) => progress.stage(ProvingStage.Mining, operationId, txHash))
let db: Database
let store: Withdrawals
beforeEach(async () => {
  db = openDatabase(memoryBackend())
  store = createWithdrawals({ db, now: () => Date.now() })
  const seed = withdrawalRecord({
    networkId: "0xnet",
    localId: "test",
    recipient: `0x${"22".repeat(20)}`,
    recipientProvenance: "saved-recipient",
    amount: "1",
    tokenSymbol: "DAI",
    source: "paylink",
    phase: "submitting",
    startTime: Date.now(),
  })
  await store.create(seed)
})

it.each([TxStatus.DROPPED, TxStatus.PROVEN])(
  "does not recover unsuccessful receipt %s as pending",
  async (status) => {
    const monitor = trackWithdrawalSubmission(prover.progress, store, "test", "op")
    try {
      await mining("op", hash)
      const node = {
        getTxReceipt: vi.fn(async () => ({ status, executionResult: TxExecutionResult.REVERTED })),
      }
      expect(await monitor.recover(node as never)).toBeNull()
    } finally {
      monitor.stop()
    }
  },
)

it("keeps an ambiguous transport failure and ignores unrelated operations", async () => {
  const monitor = trackWithdrawalSubmission(prover.progress, store, "test", "op")
  const node = {
    getTxReceipt: vi.fn(async () => {
      throw new Error("offline")
    }),
  }
  try {
    await mining("unrelated", hash)
    expect(await monitor.recover(node as never)).toBeNull()
    await monitor.stamp(hash)
    await mining("op", hash)
    expect(await monitor.recover(node as never)).toMatchObject({
      phase: "submitting",
      l2TxHash: hash,
    })
  } finally {
    monitor.stop()
  }
  await mining("op", `0x${"33".repeat(32)}`)
  expect((await store.get("test"))?.l2TxHash).toBe(hash)
})

it("saves a burn's hash on its withdrawal and on the operation it names, in one write", async () => {
  const operations = createOperations({ db, now: () => Date.now() })
  await operations.begin({ operationId: "op", flow: "withdraw", summary: "Backup" })
  await store.apply("test", { type: "patch", fields: { operationId: "op" } })
  await stampWithdrawal({ db, withdrawals: store, operations }, "test", hash)
  expect((await store.get("test"))?.l2TxHash).toBe(hash)
  expect(operations.view.get().records).toMatchObject([{ state: "sent", txHash: hash }])
})

it("saves no hash when the withdrawal names no operation", async () => {
  const operations = createOperations({ db, now: () => Date.now() })
  await expect(
    stampWithdrawal({ db, withdrawals: store, operations }, "test", hash),
  ).rejects.toThrow()
  expect((await store.get("test"))?.l2TxHash).toBeUndefined()
})

it("stamps neither the withdrawal nor its operation once the burn moved past submitting", async () => {
  const operations = createOperations({ db, now: () => Date.now() })
  await operations.begin({ operationId: "op", flow: "withdraw", summary: "Backup" })
  await store.apply("test", { type: "patch", fields: { phase: "failed", operationId: "op" } })
  const failed = await store.get("test")
  await expect(
    stampWithdrawal({ db, withdrawals: store, operations }, "test", hash),
  ).rejects.toMatchObject({ code: "invariant" })
  expect(await store.get("test")).toEqual(failed)
  expect(operations.view.get().records).toMatchObject([{ state: "local" }])
})

it("fails its own burn, and not one a node took back since", async () => {
  const failure = { code: "withdrawal.failed" } as const
  const monitor = trackWithdrawalSubmission(prover.progress, store, "test", "op")
  await monitor.stamp(hash)
  const late = { type: "submissionFailed", failure, ...(await monitor.seen()) } as const
  monitor.stop()
  expect(await store.apply("test", late)).toMatchObject({ phase: "failed", failure })

  expect(await revivePendingWithdrawal(store, hash)).toMatchObject({ phase: "submitting" })
  expect(await store.apply("test", late)).toBeUndefined()
})

it("saves the request of a burn that makes one withdrawal, never several, until a new hash drops it", async () => {
  const request = `0x${"ab".repeat(80)}` as const
  const expiresAtMs = Date.now()
  const held = async () => {
    const record = (await store.get("test"))!
    return [withdrawalMessageFacts(record).finalizationRequest, record.expiresAtMs]
  }
  const monitor = trackWithdrawalSubmission(prover.progress, store, "test", "op")
  try {
    await monitor.stamp(hash, { finalizationRequests: [request, `0x${"cd".repeat(80)}`] })
    expect(await held()).toEqual([undefined, undefined])
    await monitor.stamp(hash, { finalizationRequests: [request], expiresAtMs })
    await monitor.stamp(hash)
    expect(await held()).toEqual([request, expiresAtMs])
    await monitor.stamp(`0x${"33".repeat(32)}`, {})
    expect(await held()).toEqual([undefined, undefined])
  } finally {
    monitor.stop()
  }
})
