import { TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"
import type { PersistedRotationVerdict, SpendShape } from "@obsidion/sdk"
import { vi } from "vitest"
import type {
  FundingRow,
  RotationFlowDeps,
  SweepSeen,
} from "../../../src/core/rotation/backupRotationFlow"
import {
  persistedRotation,
  type BackupFunding,
  type BackupRotationRecord,
} from "../../../src/engine/backup/backupRotations"
import {
  fundingInFlight,
  fundingState,
  type RotationEvent,
} from "../../../src/engine/backup/rotationTransition"
import {
  createOperations,
  operationIndex,
  withOperation,
} from "../../../src/engine/operations/operations"
import type { OperationEvent } from "../../../src/engine/operations/operationTransition"
import { createCancelledApprovals } from "../../../src/engine/backup/cancelledApprovals"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { loadRecords } from "../../../src/engine/store/persistentStore"
import {
  PLAN,
  seededRotations,
  signedRecord,
  storedRotation,
  word,
} from "../../__test-helpers__/backupRotation"
import { moveTries } from "../../__test-helpers__/moveTries"

/** The rotations over `entries`: a reopen over the same entries is a reload. */
export const reopen = (entries: Map<string, string>) =>
  seededRotations(openDatabase(memoryBackend(entries)))

export const VERIFIED = { verdict: "verified" } as unknown as PersistedRotationVerdict
export const CORRUPT: PersistedRotationVerdict = { verdict: "corrupt", reason: "the signature" }
export const DAI = 10n ** 18n
/** A plan whose funding leaves 2 DAI at the deposit address. */
export const DEPOSITING = {
  ...PLAN,
  fundingAmount: ((21n * DAI) / 10n).toString(),
  deposited: (2n * DAI).toString(),
  credited: ((14n * DAI) / 10n).toString(),
}
/** The floor of `DEPOSITING`: its deposit. */
export const FLOOR = 2n * DAI
export const receipt = (status: TxStatus, reverted = false, block = 9) => ({
  status,
  executionResult: reverted ? TxExecutionResult.REVERTED : TxExecutionResult.SUCCESS,
  blockNumber: block,
  blockHash: `0xb${block}`,
})

/** The deposit address's balance at the latest block and at the settled one. */
export const balances = (deps: RotationFlowDeps, latest: bigint, settled: bigint): void => {
  ;(deps.l1.sipaBalance as ReturnType<typeof vi.fn>).mockImplementation(
    async (_sipa: string, at?: unknown) => (at === "latest" ? latest : settled),
  )
}

/** The rotation store fails each write `refused` picks with `err`, and takes every other. */
export const refuseWrites = (
  deps: RotationFlowDeps,
  err: unknown,
  refused: (event: RotationEvent) => boolean,
): void => {
  const apply = deps.store.apply
  vi.spyOn(deps.store, "apply").mockImplementation((owner, event) =>
    refused(event) ? Promise.reject(err) : apply(owner, event),
  )
}

/** Whether `event` writes a held send's `failed` or `rejected`. */
export const heldSendEnded = (event: RotationEvent): boolean =>
  event.type === "heldSend" && (event.event.type === "failed" || event.event.type === "rejected")

export interface World {
  clock: { t: number }
  receipts: Map<string, ReturnType<typeof receipt>>
  finalizedAt: number
  rows: Map<string, FundingRow>
  balance: bigint
  sweep?: SweepSeen
  recovery?: `0x${string}`
  /** The L1 block a recovery landed in. */
  recoveryBlock: number
  /** The settled L1 block: a block above it is not settled. */
  l1Settled: number
  settled: boolean
  releaseSettled: boolean
  shape: SpendShape
  hashes: number
  /** The open paylinks the one-key account made. */
  links: string[]
  refundable: Record<string, "now" | "later" | "spending" | "spent">
}

export function harness(over: Partial<World> = {}) {
  const world: World = {
    clock: { t: 2000 },
    receipts: new Map(),
    finalizedAt: 0,
    rows: new Map(),
    balance: 0n,
    recoveryBlock: 70,
    l1Settled: 100,
    settled: true,
    releaseSettled: true,
    shape: { notes: [3n * DAI], depositTotal: 0n, balance: 3n * DAI },
    hashes: 0,
    links: [],
    refundable: {},
    ...over,
  }
  const storage = new Map<string, string>()
  const store = reopen(storage)
  const operations = createOperations({
    db: openDatabase(memoryBackend(storage)),
    now: () => world.clock.t,
  })
  let minted = 1
  const nextHash = () => word(0x100 + ++world.hashes)
  // The settle Task asks with a TxHash, the flow with its string.
  const receiptOf = async (hash: unknown) =>
    world.receipts.get(String(hash)) ?? receipt(TxStatus.DROPPED)
  const { asSend, asRefund, asFund, stamp, joined, statesOf, failing, failingRefund } = moveTries(
    operations,
    { getTxReceipt: receiptOf },
    () => world.clock.t,
  )
  const cancelledApprovals = createCancelledApprovals({ db: openDatabase(memoryBackend(storage)) })
  const deps: RotationFlowDeps = {
    store,
    cancelledApprovals,
    now: () => world.clock.t,
    mintAttemptId: () => `attempt-${++minted}`,
    activeSince: 1000,
    session: "life-1",
    operations,
    verify: vi.fn(async () => VERIFIED),
    fundability: vi.fn(async () => "fundable" as const),
    route: vi.fn(async () => "ok" as const),
    l1: {
      settledBlock: vi.fn(async () => ({ number: world.l1Settled, hash: word(0xf1) })),
      isSettled: vi.fn(async ({ blockNumber }) => world.settled && blockNumber <= world.l1Settled),
      txBlock: vi.fn(async () => ({ blockNumber: world.recoveryBlock, blockHash: word(0x70) })),
      sipaBalance: vi.fn(async () => world.balance),
      sweep: vi.fn(async () => world.sweep),
      recovery: vi.fn(async () => world.recovery),
      releaseSettled: vi.fn(async () => world.releaseSettled),
    },
    node: {
      getTxReceipt: vi.fn(receiptOf),
      finalizedTimestampMs: vi.fn(async () => world.finalizedAt),
    },
    tracker: {
      row: vi.fn(async (localId: string) => world.rows.get(localId)),
      stamp: vi.fn(stamp),
    },
    sign: vi.fn(async () => "0x26" as const),
    publish: vi.fn(async () => undefined),
    republish: vi.fn(async () => undefined),
    fund: vi.fn(
      asFund(async (onTxHash) => {
        const hash = nextHash()
        world.receipts.set(hash, receipt(TxStatus.PENDING))
        await onTxHash(hash, { expiresAtMs: 5000 })
      }),
    ),
    reroot: vi.fn(async () => ({ switched: true, rebound: true })),
    move: {
      tokens: vi.fn(async () => ["tok"]),
      shape: vi.fn(async () => world.shape),
      deposits: vi.fn(async () => ({ kind: "exact" as const, amounts: [] })),
      cap: vi.fn(async () => 2n * DAI),
      usesLeft: vi.fn(async () => true),
      send: vi.fn(
        asSend(async (_t, _a, onTxHash) => {
          const hash = nextHash()
          world.receipts.set(hash, receipt(TxStatus.PENDING))
          await onTxHash(hash, { expiresAtMs: 5000 })
        }),
      ),
      links: vi.fn(async () => world.links),
      refundable: vi.fn(async (link: string) => world.refundable[link] ?? "now"),
      refund: vi.fn(
        asRefund(async (_l, onTxHash) => {
          const hash = nextHash()
          world.receipts.set(hash, receipt(TxStatus.PENDING))
          await onTxHash(hash, { expiresAtMs: 5000 })
        }),
      ),
      declined: vi.fn(
        (err: unknown) => err instanceof DOMException && err.name === "NotAllowedError",
      ),
    },
  }
  /** Writes `f`'s withdraw Operation as an earlier life left it: sent with `txHash`, then `end`. */
  const payOp = async (
    f: Pick<BackupFunding, "operationId">,
    txHash: string,
    end?: OperationEvent,
  ) => {
    await operations.begin({ operationId: f.operationId, flow: "withdraw", summary: "" })
    await operations.apply(f.operationId, { type: "sent", txHash })
    operations.release(f.operationId)
    if (end) await operations.apply(f.operationId, end)
  }
  /** Each funding as it reads now: its saved fields, its state as its Operation joins it, and its hash. */
  const fundingsNow = async (fundings: readonly BackupFunding[]) => {
    const ops = operationIndex(await loadRecords(operations.view))
    return fundings.map((f) => {
      const op = withOperation(f, ops).op
      return { ...f, state: fundingState(f, ops), ...(op?.txHash && { txHash: op.txHash }) }
    })
  }
  /** Whether a funding of `record` may land, as its Operation joins it now. */
  const landing = async (record: Pick<BackupRotationRecord, "fundings">) =>
    fundingInFlight(record, operationIndex(await loadRecords(operations.view)))
  return {
    deps,
    cancelledApprovals,
    world,
    fundingsNow,
    landing,
    store,
    storage,
    operations,
    payOp,
    asSend,
    asRefund,
    asFund,
    joined,
    statesOf,
    failing,
    failingRefund,
  }
}

export const prepared = (() => {
  const { signature: _s, ...rest } = persistedRotation(storedRotation())
  return rest
})()

export const finish = (record: ReturnType<typeof signedRecord>) => {
  const { envelopeHex: _e, ...backup } = record.backup
  const { signature: _s, add, ...rotation } = record.rotation!
  const { envelope: _v, ...addRest } = add
  return { ...record, backup, rotation: { ...rotation, add: addRest } }
}
