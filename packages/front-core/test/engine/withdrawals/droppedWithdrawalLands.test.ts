// @vitest-environment node
/**
 * A sent burn a node answers dropped, as one does for any tx it does not hold. It waits while it can
 * still land, and its withdrawal ends as any other once it does.
 */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"
import { CLOCK_SKEW_MARGIN_MS, MAX_TX_LIFETIME_MS } from "@obsidion/core/constants"
import type { Hex } from "viem"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { memoryStore } from "../../../src/engine/store/store"
import {
  withdrawalRecord,
  type WithdrawalBurnFields,
} from "../../../src/engine/withdrawals/withdrawalRecord"
import { createWithdrawals } from "../../../src/engine/withdrawals/withdrawals"
import {
  withdrawalStepper,
  type TrackerWiring,
  type WithdrawalTrackerNode,
} from "../../../src/engine/withdrawals/withdrawalTracker"

const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex
const [BURN, ID, RELEASE] = ["11", "ab", "4e"].map(hash) as [Hex, Hex, Hex]
const DEPLOYMENT = { portal: hash("aa"), l2Token: hash("0b") }
const SENT_AT = 1_700_000_000_000
const MINED = { status: TxStatus.CHECKPOINTED, blockNumber: 7 }
const DROPPED = { status: TxStatus.DROPPED }
const REVERTED = { status: TxStatus.CHECKPOINTED, executionResult: TxExecutionResult.REVERTED }

const NONCE = hash("22")
const SKY_MOVE = {
  skyMove: {
    direction: "in",
    factory: `0x${"fa".repeat(20)}`,
    recipientCommitment: NONCE,
    recoveryCommitment: NONCE,
    relayerTip: "0",
    nonce: NONCE,
  },
} as const
const VAULT_MOVE = { vaultMove: { holdingId: "vault", nonce: NONCE } }

/** The expiry a send saves with its hash. */
const SAVED = { expiresAtMs: SENT_AT + 3_600_000 }
/** The last moment a dropped answer leaves a burn in flight, with a saved expiry and without. */
const EXPIRY_ENDS = SAVED.expiresAtMs + CLOCK_SKEW_MARGIN_MS
const LIFE_ENDS = SENT_AT + MAX_TX_LIFETIME_MS + CLOCK_SKEW_MARGIN_MS

const WAITS = { phase: "submitting" }
const FAILS = { phase: "failed", failure: { code: "withdrawal.dropped" } }

type Receipt = { status: TxStatus; blockNumber?: number; executionResult?: TxExecutionResult }

/** A device over what the chain says of its burn, `kind` being what the burn pays for. */
async function sentBurn(kind: Partial<WithdrawalBurnFields>, answer: Receipt) {
  const backend = memoryBackend()
  const chain = {
    receipt: async (): Promise<Receipt> => answer,
    released: false,
    now: SENT_AT,
  }
  /** The records the device holds and a pass over them, as each start of the wallet opens them. */
  const open = async () => {
    const now = () => chain.now
    const db = openDatabase(backend)
    const store = createWithdrawals({ db, now })
    await store.all()
    const pass = withdrawalStepper(
      store,
      {
        db,
        node: { getTxReceipt: () => chain.receipt() } as unknown as WithdrawalTrackerNode,
        live: memoryStore<ReadonlySet<string>>(new Set()).readonly,
        deployment: DEPLOYMENT,
        withdrawalIds: (async () => [
          { withdrawalId: { toString: () => ID }, messageHash: Fr.ONE },
        ]) as unknown as TrackerWiring["withdrawalIds"],
        finalizationReader: {
          isSpent: async () => chain.released,
          spentMany: async () => [],
          releasesOf: async () => [{ txHash: RELEASE, blockNumber: 1n, logIndex: 0 }],
        },
      },
      now,
    )
    return { store, pass, record: async () => (await store.get("w1"))! }
  }
  const device = await open()
  await device.store.create(
    withdrawalRecord({
      localId: "w1",
      networkId: "0xnet",
      phase: "submitting",
      l2TxHash: BURN,
      recipient: "0x1234567890abcdef1234567890abcdef12345678",
      recipientProvenance: "saved-recipient",
      amount: "1",
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      startTime: SENT_AT,
      deployment: DEPLOYMENT,
      ...kind,
    }),
  )
  return { chain, device, open }
}

/** The record of a burn a node answers `answer` for a while, that then mines and is released. */
async function landedAfter(answer: TxStatus, restarts: boolean) {
  const { chain, device, open } = await sentBurn({}, { status: answer })
  const tick = async (on: typeof device) => {
    chain.now += 60_000
    await on.pass()
    return on.record()
  }
  for (let i = 0; i < 3; i++) expect(await tick(device)).toMatchObject(WAITS)

  const later = restarts ? await open() : device
  chain.receipt = async () => MINED
  expect(await tick(later)).toMatchObject({
    phase: "awaiting_proven",
    blockNumber: MINED.blockNumber,
  })
  chain.receipt = async () => ({ ...MINED, status: TxStatus.PROVEN })
  chain.released = true
  for (let i = 0; i < 3; i++) await tick(later)
  return later.record()
}

describe("a withdrawal whose burn a node answered dropped", () => {
  it.each([
    ["in the same session", false],
    ["after a restart", true],
  ])("ends as one whose burn stayed pending, once it mines %s", async (_case, restarts) => {
    const landed = await landedAfter(TxStatus.DROPPED, restarts)
    expect(landed).toMatchObject({
      phase: "done",
      messages: [{ withdrawalId: ID, released: true, outcome: { l1TxHash: RELEASE } }],
    })
    expect(landed).toEqual(await landedAfter(TxStatus.PENDING, restarts))
  })

  it("lands when the answer was asked for before its expiry and read after it", async () => {
    const { chain, device } = await sentBurn(SAVED, DROPPED)
    chain.receipt = async () => {
      chain.now = EXPIRY_ENDS + 1
      return DROPPED
    }
    await device.pass()
    expect(await device.record()).toMatchObject(WAITS)

    chain.receipt = async () => MINED
    await device.pass()
    expect(await device.record()).toMatchObject({ phase: "awaiting_proven" })
  })

  it("stays mined when the answer that would end it comes after it mined", async () => {
    const { chain, device } = await sentBurn({}, DROPPED)
    chain.now = LIFE_ENDS + 1
    chain.receipt = async () => {
      await device.store.apply("w1", { type: "mined", l2TxHash: BURN, blockNumber: 7 })
      return DROPPED
    }
    await device.pass()
    const record = await device.record()
    expect(record).toMatchObject({ phase: "l2_mined", blockNumber: 7 })
    expect(record.failure).toBeUndefined()
  })
})

it.each([
  ["a withdrawal's, dropped at its saved expiry, waits", SAVED, DROPPED, EXPIRY_ENDS, WAITS],
  ["a withdrawal's, dropped past its saved expiry, fails", SAVED, DROPPED, EXPIRY_ENDS + 1, FAILS],
  [
    "a withdrawal's saved with no expiry, dropped at a tx's longest life, waits",
    {},
    DROPPED,
    LIFE_ENDS,
    WAITS,
  ],
  [
    "a withdrawal's saved with no expiry, dropped past a tx's longest life, fails",
    {},
    DROPPED,
    LIFE_ENDS + 1,
    FAILS,
  ],
  [
    "a Sky move's, dropped at its saved expiry, waits",
    { ...SKY_MOVE, ...SAVED },
    DROPPED,
    EXPIRY_ENDS,
    WAITS,
  ],
  [
    "a vault move's, dropped at its saved expiry, waits",
    { ...VAULT_MOVE, ...SAVED },
    DROPPED,
    EXPIRY_ENDS,
    WAITS,
  ],
  [
    "a move's, dropped past its saved expiry, fails",
    { ...SKY_MOVE, ...SAVED },
    DROPPED,
    EXPIRY_ENDS + 1,
    FAILS,
  ],
  ["a withdrawal's whose inclusion reverted fails at once", SAVED, REVERTED, SENT_AT, FAILS],
  [
    "a move's whose inclusion reverted fails at once",
    { ...SKY_MOVE, ...SAVED },
    REVERTED,
    SENT_AT,
    FAILS,
  ],
  ["a link's, dropped, fails at once", { source: "paylink", ...SAVED }, DROPPED, SENT_AT, FAILS],
  ["a backup's, dropped, fails at once", { intent: "backup", ...SAVED }, DROPPED, SENT_AT, FAILS],
] as const)("a sent burn, %s", async (_case, kind, receipt, at, ends) => {
  const { chain, device } = await sentBurn(kind, receipt)
  chain.now = at
  await device.pass()
  expect(await device.record()).toMatchObject(ends)
})
