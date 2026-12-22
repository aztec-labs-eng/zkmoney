import { TxHash } from "@aztec-labs/stdlib/tx"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import { isFailedSubmission } from "../../core/services/transactions/trackSubmission"
import { PaylinkActionEnum, TokenActionEnum } from "@obsidion/core/constants"
import type { Transaction, TransactionStatus } from "../../types/transactions"
import type { Database, Write } from "../store/database"
import { bestEffort, WalletError } from "../errors"
import {
  operationTransition,
  type OperationBase,
  type OperationEvent,
  type OperationKind,
  type OperationRecord,
} from "./operationTransition"
import { loadRecords, persistentStore, type RecordSet } from "../store/persistentStore"
import { derived, memoryStore, type ReadonlyStore } from "../store/store"
import { migrateOperations } from "../../storageMigrations/operations"

const PREFIX = "acct/operations"

const ENDED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

export type OperationInput = Pick<
  OperationBase,
  "operationId" | "flow" | "summary" | "parent" | "resumable" | "background"
> &
  OperationKind

export interface Operations {
  readonly ready: Promise<void>
  readonly view: ReadonlyStore<RecordSet<OperationRecord>>
  readonly live: ReadonlyStore<ReadonlySet<string>>
  readonly running: ReadonlyStore<readonly OperationRecord[]>
  readonly ended: ReadonlyStore<readonly OperationRecord[]>
  readonly tabBound: ReadonlyStore<OperationRecord | undefined>
  get(operationId: string): Promise<OperationRecord | undefined>
  begin(input: OperationInput, at?: number, w?: Write): Promise<void>
  apply(operationId: string, event: OperationEvent, w?: Write): Promise<OperationRecord | undefined>
  resume(operationId: string): Promise<void>
  release(operationId: string): void
  remove(operationId: string, w?: Write): Promise<void>
  sweep(activeSince: number, at?: number, held?: (operationId: string) => boolean): Promise<void>
  resolveSent(node: Pick<AztecNode, "getTxReceipt">, at?: number): Promise<void>
  dismissEnded(at?: number): Promise<void>
}

export type Funding = OperationRecord["state"] | "unsent"

export interface OperationIndex {
  byId: ReadonlyMap<string, OperationRecord>
  byHash: ReadonlyMap<string, OperationRecord>
  refunds: ReadonlyMap<string, OperationRecord>
}

export function operationIndex(records: readonly OperationRecord[]): OperationIndex {
  const byId = new Map<string, OperationRecord>()
  const byHash = new Map<string, OperationRecord>()
  const refunds = new Map<string, OperationRecord>()
  for (const r of records) {
    byId.set(r.operationId, r)
    if (r.txHash) byHash.set(r.txHash.toLowerCase(), r)
    if (r.kind === "paylink-refund" && r.state === "local") refunds.set(r.payload.linkId, r)
  }
  return { byId, byHash, refunds }
}

export const FUNDING_STATUS: Record<Funding, TransactionStatus> = {
  unsent: "failed",
  local: "pending",
  sent: "pending",
  settled: "success",
  failed: "failed",
}

export function withOperation<R extends { id?: string; operationId?: string; txHash?: string }>(
  record: R,
  index: OperationIndex,
): { record: R; op?: OperationRecord; funding: Funding; refunding?: OperationRecord } {
  const op =
    (record.operationId && index.byId.get(record.operationId)) ||
    (record.txHash && index.byHash.get(record.txHash.toLowerCase())) ||
    undefined
  const refunding = record.id === undefined ? undefined : index.refunds.get(record.id)
  const joined = { record, ...(refunding ? { refunding } : {}) }
  if (op) return { ...joined, op, funding: op.state }
  return { ...joined, funding: record.txHash ? "settled" : "unsent" }
}

export type TransferOperation = Extract<OperationRecord, { kind: string }>

export const isTransfer = (op: OperationRecord): op is TransferOperation => op.kind !== undefined

const PAYOUT = {
  "paylink-claim": PaylinkActionEnum.CLAIM,
  "paylink-refund": PaylinkActionEnum.CLAIM_BACK,
} as const

export function operationRow(op: TransferOperation): Transaction {
  const status = FUNDING_STATUS[op.state]
  const base = {
    id: op.txHash ? op.txHash.toLowerCase() : op.operationId,
    operationId: op.operationId,
    networkId: op.payload.networkId,
    timestamp: op.startedAt,
    status,
    txHash: op.txHash ?? "",
    token: op.payload.token,
    amountAtomic: BigInt(op.payload.amountAtomic),
    memo: op.payload.memo,
    ...(op.endedAt !== undefined ? { endTime: op.endedAt } : {}),
    ...(status === "failed"
      ? { failure: { code: op.cause === "interrupted" ? "tx.interrupted" : "tx.failed" } }
      : {}),
  }
  if (op.kind === "send") {
    const { to, toTag, requestId } = op.payload
    return { ...base, action: TokenActionEnum.SEND, to, toTag, requestId } as Transaction
  }
  const action = PAYOUT[op.kind]
  const { flavor } = op.payload
  return { ...base, action, emailPaymentAction: action, kind: op.kind, flavor } as Transaction
}

export function operationRows(
  ops: RecordSet<OperationRecord>,
  keep: (op: TransferOperation) => boolean = () => true,
): RecordSet<Transaction> {
  const records = ops.records.filter(isTransfer).filter(keep).map(operationRow)
  return { records, loaded: ops.loaded, failed: ops.failed }
}

export const refundRuns = (ops: Pick<Operations, "view">, id: string): boolean =>
  !!withOperation({ id }, operationIndex(ops.view.get().records)).refunding

const listed = (r: OperationRecord) => !r.background
const newestFirst = (a: OperationRecord, b: OperationRecord) => b.startedAt - a.startedAt
const sameList = (a: readonly OperationRecord[], b: readonly OperationRecord[]) =>
  a.length === b.length && a.every((r, i) => r === b[i])

export function createOperations({
  db,
  legacy,
  transfers,
  now,
}: {
  db: Database
  now: () => number
  legacy?: { db: Pick<Database, "get">; scope: string | null }
  transfers?: { ready: Promise<void> }
}): Operations {
  const store = persistentStore<OperationRecord>(db, {
    prefix: PREFIX,
    version: 4,
    id: (r) => r.operationId,
    load: "all",
    after: transfers?.ready,
    migrate: (from, w) => migrateOperations(from, w, { db, prefix: PREFIX, legacy }),
  })
  const live = memoryStore<ReadonlySet<string>>(new Set())
  const beginning = new Set<string>()
  const own = (operationId: string, on: boolean) => {
    if (live.get().has(operationId) === on) return
    const next = new Set(live.get())
    if (on) next.add(operationId)
    else next.delete(operationId)
    live.set(next)
  }
  const list = (keep: (r: OperationRecord) => boolean) =>
    derived([store.view], ({ records }) => records.filter(keep).sort(newestFirst), sameList)
  const apply = (operationId: string, event: OperationEvent, w?: Write) =>
    store.apply(operationId, (r) => (r ? operationTransition(r, event) : undefined), w)
  return {
    ready: store.ready,
    view: store.view,
    live: live.readonly,
    running: list((r) => listed(r) && (r.state === "local" || r.state === "sent")),
    ended: list((r) => listed(r) && r.endedAt !== undefined),
    tabBound: derived([store.view, live.readonly], ({ records }, owned) =>
      records.find((r) => r.state === "local" && listed(r) && owned.has(r.operationId)),
    ),
    async get(operationId) {
      await store.ready
      return db.write((w) => store.get(operationId, w))
    },
    async begin(input, at = now(), w) {
      await loadRecords(store.view)
      const { operationId } = input
      if (live.get().has(operationId) || beginning.has(operationId))
        throw new WalletError("operation.running", operationId)
      const held = store.view.get().records.find((r) => r.operationId === operationId)
      if (held?.state === "sent" || held?.state === "settled")
        throw new WalletError("operation.sent", operationId)
      beginning.add(operationId)
      try {
        await store.put({ ...input, state: "local", startedAt: at }, w)
      } finally {
        beginning.delete(operationId)
      }
      own(operationId, true)
    },
    async apply(operationId, event, w) {
      if (event.type === "settled" || event.type === "failed") own(operationId, false)
      return apply(operationId, event, w)
    },
    async resume(operationId) {
      const record = await apply(operationId, { type: "resumed" })
      if (record) own(operationId, true)
    },
    release: (operationId) => own(operationId, false),
    async remove(operationId, w) {
      own(operationId, false)
      await store.remove(operationId, w)
    },
    async sweep(activeSince, at = now(), held = () => false) {
      const records = await loadRecords(store.view)
      await db.write(async (w) => {
        for (const r of records) {
          if (r.endedAt !== undefined && at - r.endedAt > ENDED_RETENTION_MS) {
            if (!r.kind && !(r.state === "failed" && r.txHash) && !held(r.operationId))
              await store.remove(r.operationId, w)
          } else if (r.state === "local" && r.startedAt <= activeSince && !r.resumable) {
            const lost = r.provingStartedAt !== undefined || r.handedOffAt !== undefined
            if (!lost && !r.kind) await store.remove(r.operationId, w)
            else {
              const failed = {
                type: "failed",
                cause: "interrupted",
                at,
                quiet: !lost,
              } as const
              await store.apply(r.operationId, (s) => s && operationTransition(s, failed), w)
            }
          }
        }
      })
    },
    async resolveSent(node, at = now()) {
      const records = await loadRecords(store.view)
      const owned = live.get()
      for (const r of records) {
        if (r.state !== "sent" || r.resumable || owned.has(r.operationId) || !r.txHash) continue
        const receipt = await bestEffort("unknown", node.getTxReceipt(TxHash.fromString(r.txHash)))
        if (!receipt) continue
        if (isFailedSubmission(receipt))
          await apply(r.operationId, { type: "failed", cause: "dropped", at })
        else if (receipt.blockNumber !== undefined)
          await apply(r.operationId, { type: "settled", txHash: r.txHash, at })
      }
    },
    async dismissEnded(at = now()) {
      const records = await loadRecords(store.view)
      await db.write(async (w) => {
        for (const r of records)
          await store.apply(
            r.operationId,
            (s) => s && operationTransition(s, { type: "dismissed", at }),
            w,
          )
      })
    },
  }
}
