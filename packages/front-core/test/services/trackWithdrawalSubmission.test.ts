import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { openDatabase } from "../../src/engine/store/database"
import { beforeEach, describe, expect, it } from "vitest"
import { TxStatus, TxExecutionResult } from "@aztec-labs/stdlib/tx"
import { CLOCK_SKEW_MARGIN_MS, MAX_TX_LIFETIME_MS } from "@obsidion/core/constants"
import { ProvingStage } from "@obsidion/core/types"
import type { WithdrawalFinalizationReader } from "@obsidion/sdk"
import { createProver } from "../../src/engine/runtime/prover"
import { createWithdrawals, type Withdrawals } from "../../src/engine/withdrawals/withdrawals"
import { withdrawalMessageFacts } from "../../src/engine/withdrawals/withdrawalMessage"
import {
  withdrawalRecord,
  type WithdrawalBurnFields,
} from "../../src/engine/withdrawals/withdrawalRecord"
import {
  revivePendingWithdrawal,
  stampWithdrawal,
  trackWithdrawalSubmission,
  type BurnChain,
} from "../../src/engine/withdrawals/withdrawalTracker"
import { createOperations } from "../../src/engine/operations/operations"
import type { Database } from "../../src/engine/store/database"

const hash = `0x${"11".repeat(32)}` as const
const prover = createProver({ now: () => Date.now() })
/** The wallet's send reaching Mining with its hash, in its own turn. */
const mining = (operationId: string, txHash: string) =>
  prover.turn(async (progress) => progress.stage(ProvingStage.Mining, operationId, txHash))
const LIVE = { portal: `0x${"aa".repeat(20)}`, l2Token: `0x${"0b".repeat(32)}` } as const
const RETIRED = { ...LIVE, portal: `0x${"cc".repeat(20)}` } as const
let db: Database
let store: Withdrawals
const seed = (over: Partial<WithdrawalBurnFields> = {}) =>
  withdrawalRecord({
    networkId: "0xnet",
    localId: "test",
    recipient: `0x${"22".repeat(20)}`,
    recipientProvenance: "saved-recipient",
    amount: "1",
    tokenSymbol: "DAI",
    source: "paylink",
    phase: "submitting",
    startTime: Date.now(),
    ...over,
  })
/** The node a flow asks of its burn, over an L1 no case here needs. */
const chainOf = (getTxReceipt: () => Promise<object>): BurnChain => {
  const rails = async () => {
    throw new Error("L1 was asked")
  }
  return { node: { getTxReceipt } as unknown as BurnChain["node"], db, rails }
}
beforeEach(async () => {
  db = openDatabase(memoryBackend())
  store = createWithdrawals({ db, now: () => Date.now() })
  await store.create(seed())
})

it.each([TxStatus.DROPPED, TxStatus.PROVEN])(
  "does not recover unsuccessful receipt %s as pending",
  async (status) => {
    const monitor = trackWithdrawalSubmission(prover.progress, store, "test", "op")
    try {
      await mining("op", hash)
      const chain = chainOf(async () => ({ status, executionResult: TxExecutionResult.REVERTED }))
      expect(await monitor.recover(chain, Date.now())).toBeNull()
    } finally {
      monitor.stop()
    }
  },
)

it("keeps an ambiguous transport failure and ignores unrelated operations", async () => {
  const monitor = trackWithdrawalSubmission(prover.progress, store, "test", "op")
  const chain = chainOf(async () => {
    throw new Error("offline")
  })
  try {
    await mining("unrelated", hash)
    expect(await monitor.recover(chain, Date.now())).toBeNull()
    await monitor.stamp(hash)
    await mining("op", hash)
    expect(await monitor.recover(chain, Date.now())).toMatchObject({
      phase: "submitting",
      l2TxHash: hash,
    })
  } finally {
    monitor.stop()
  }
  await mining("op", `0x${"33".repeat(32)}`)
  expect((await store.get("test"))?.l2TxHash).toBe(hash)
})

describe("a burn whose send failed, and which a node answers dropped", () => {
  const withdrawalId = `0x${"1d".repeat(32)}` as const
  const messageHash = `0x${"a7".repeat(32)}` as const
  const finalizationRequest = "0xfeed" as const
  const withdrawal = { withdrawalId, amount: 1n, messageHash, finalizationRequest }
  const DEAD_AT = MAX_TX_LIFETIME_MS + CLOCK_SKEW_MARGIN_MS + 1

  const reader = (isSpent: () => Promise<boolean>): WithdrawalFinalizationReader => ({
    isSpent,
    spentMany: async () => [],
    resolveL1TxHash: async () => undefined,
  })

  describe.each<[string, Partial<WithdrawalBurnFields>]>([
    ["past its expiry", { source: undefined }],
    ["that pays for a link", {}],
  ])("%s", (_, kind) => {
    it.each<[string, string, () => Promise<boolean>, object | null]>([
      ["waits", "shows its release", async () => true, { released: true }],
      [
        "waits",
        "cannot be asked",
        () => Promise.reject(new Error("rpc down")),
        { released: false },
      ],
      ["is given up", "shows no release", async () => false, null],
    ])("%s where L1 %s", async (_, __, isSpent, waiting) => {
      await store.create(seed({ ...kind, startTime: 0, deployment: RETIRED }))
      const monitor = trackWithdrawalSubmission(prover.progress, store, "test", "op")
      await monitor.stamp(hash, { withdrawals: [withdrawal] })
      await mining("op", hash)
      // Only the portal it burned on knows of it.
      const rails = {
        deployment: LIVE,
        finalizationReader: reader(async () => false),
        readerForDeployment: () => reader(isSpent),
      }
      const node = chainOf(async () => ({ status: TxStatus.DROPPED })).node
      const pending = await monitor.recover({ node, db, rails: async () => rails }, DEAD_AT)
      monitor.stop()
      if (waiting) expect(pending).toMatchObject({ phase: "submitting", l2TxHash: hash })
      else expect(pending).toBeNull()
      expect((await store.get("test"))!.messages).toMatchObject([waiting ?? { released: false }])
    })
  })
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

it("keeps the request of a burn's withdrawal and its expiry until a new hash drops them", async () => {
  const request = `0x${"ab".repeat(80)}` as const
  const messageHash = `0x${"a7".repeat(32)}` as const
  const withdrawalId = `0x${"1d".repeat(32)}` as const
  const withdrawal = { withdrawalId, amount: 1n, messageHash, finalizationRequest: request }
  const expiresAtMs = Date.now()
  const held = async () => {
    const record = (await store.get("test"))!
    return [withdrawalMessageFacts(record).finalizationRequest, record.expiresAtMs]
  }
  const monitor = trackWithdrawalSubmission(prover.progress, store, "test", "op")
  try {
    await monitor.stamp(hash, { withdrawals: [withdrawal], expiresAtMs })
    await monitor.stamp(hash)
    expect(await held()).toEqual([request, expiresAtMs])
    await monitor.stamp(`0x${"33".repeat(32)}`, {})
    expect(await held()).toEqual([undefined, undefined])
  } finally {
    monitor.stop()
  }
})
