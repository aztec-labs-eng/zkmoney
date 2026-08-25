/**
 * The local copy of one group's IOU ledger: what each member recorded, what was retracted, which
 * settle-up rounds were proposed and which of their edges were paid. One key per group id.
 *
 * Rows are append-only. An expense is never edited — a correction is the recorder voiding their own
 * entry and adding a new one — so the file is a history, not a current state, and voids are applied
 * on the way out.
 *
 * Reads are fail-closed. A key whose JSON will not parse reads as an empty ledger; a single row
 * that will not decode is dropped and counted in `malformed`, never allowed to take the rest of the
 * ledger with it. Amounts live at rest as decimal strings and come back as bigints, and signed
 * strings are stored exactly as they were signed.
 */

import {
  normalizeGroupTag,
  type GroupExpense,
  type GroupExpenseVoid,
  type GroupSettledEdge,
  type GroupSettlementRound,
  type GroupSplitKind,
  type Settlement,
} from "../services/groups/ledgerTypes.js"
import { settledEdgeKey } from "../services/groups/settlementPlan.js"
import type { IStorageAdapter, StorageLock } from "./adapter.js"
import { GROUP_LEDGER_STORAGE_PREFIX } from "./storage-constants.js"

/** One group's ledger as callers see it. */
export interface GroupLedgerView {
  /** Live expenses, oldest first. Voided entries are not here. */
  expenses: GroupExpense[]
  /** Retracted entries, kept so a screen can show the history. */
  voided: GroupExpense[]
  voids: GroupExpenseVoid[]
  /** Proposed settle-up rounds, oldest first. */
  rounds: GroupSettlementRound[]
  /** Edges actually transferred, across every round. */
  settled: GroupSettledEdge[]
  /** Rows that would not decode and were left out. */
  malformed: number
}

interface StoredLedger {
  expenses: unknown[]
  voids: unknown[]
  rounds: unknown[]
  settled: unknown[]
}

const DECIMAL = /^[0-9]+$/
const SPLIT_KINDS: GroupSplitKind[] = ["equal", "shares", "exact"]

const emptyLedger = (): StoredLedger => ({ expenses: [], voids: [], rounds: [], settled: [] })

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null
}

function amount(value: unknown): bigint | null {
  if (typeof value !== "string" || !DECIMAL.test(value)) return null
  return BigInt(value)
}

function timestamp(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function decodeExpense(row: unknown): GroupExpense | null {
  if (!row || typeof row !== "object") return null
  const r = row as Record<string, unknown>
  const id = str(r.id)
  const groupId = str(r.groupId)
  const payerTag = str(r.payerTag)
  const recordedBy = str(r.recordedBy)
  const signature = str(r.signature)
  const value = amount(r.amount)
  const recordedAt = timestamp(r.recordedAt)
  const splitKind = SPLIT_KINDS.find((k) => k === r.splitKind)
  if (!id || !groupId || !payerTag || !recordedBy || !signature) return null
  if (value === null || recordedAt === null || !splitKind) return null
  if (!Array.isArray(r.between) || r.between.length === 0) return null
  const between = r.between.map(str)
  if (between.some((tag) => tag === null)) return null

  let weights: bigint[] | undefined
  if (r.weights !== undefined) {
    if (!Array.isArray(r.weights)) return null
    const decoded = r.weights.map(amount)
    if (decoded.some((w) => w === null)) return null
    weights = decoded as bigint[]
  }

  return {
    id,
    groupId,
    payerTag,
    // Verbatim: the signature covers these bytes. Sanitize at display, never at rest.
    description: str(r.description) ?? "",
    amount: value,
    between: between as string[],
    splitKind,
    ...(weights ? { weights } : {}),
    recordedAt,
    recordedBy,
    signature,
  }
}

function decodeVoid(row: unknown): GroupExpenseVoid | null {
  if (!row || typeof row !== "object") return null
  const r = row as Record<string, unknown>
  const groupId = str(r.groupId)
  const expenseId = str(r.expenseId)
  const recordedBy = str(r.recordedBy)
  const signature = str(r.signature)
  if (!groupId || !expenseId || !recordedBy || !signature) return null
  const voidedAt = timestamp(r.voidedAt)
  return { groupId, expenseId, recordedBy, signature, ...(voidedAt === null ? {} : { voidedAt }) }
}

function decodeEdge(row: unknown): Settlement | null {
  if (!row || typeof row !== "object") return null
  const r = row as Record<string, unknown>
  const fromTag = str(r.fromTag)
  const toTag = str(r.toTag)
  const value = amount(r.amount)
  if (!fromTag || !toTag || value === null || value <= 0n) return null
  return { fromTag, toTag, amount: value }
}

function decodeRound(row: unknown): GroupSettlementRound | null {
  if (!row || typeof row !== "object") return null
  const r = row as Record<string, unknown>
  const groupId = str(r.groupId)
  const round = str(r.round)
  const proposedBy = str(r.proposedBy)
  const signature = str(r.signature)
  const proposedAt = timestamp(r.proposedAt)
  if (!groupId || !round || !proposedBy || !signature || proposedAt === null) return null
  if (!Array.isArray(r.edges)) return null
  const edges = r.edges.map(decodeEdge)
  if (edges.some((edge) => edge === null)) return null
  return { groupId, round, edges: edges as Settlement[], proposedBy, proposedAt, signature }
}

/** A stored settled edge always names its round — the ingest resolves it before writing, so an
 * edge no signed round calls for never reaches disk. */
function decodeSettled(row: unknown): GroupSettledEdge | null {
  if (!row || typeof row !== "object") return null
  const r = row as Record<string, unknown>
  const edge = decodeEdge(row)
  const groupId = str(r.groupId)
  const round = str(r.round)
  const txHash = str(r.txHash)
  if (!edge || !groupId || !round || !txHash) return null
  const signature = str(r.signature)
  const settledAt = timestamp(r.settledAt)
  return {
    groupId,
    round,
    ...edge,
    txHash,
    ...(signature ? { signature } : {}),
    ...(settledAt === null ? {} : { settledAt }),
  }
}

function encode(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString()
  if (Array.isArray(value)) return value.map(encode)
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encode(v)]))
  }
  return value
}

/**
 * `IStorageAdapter`-backed ledger store, one key per group. Change listeners fire after every write
 * so a group screen re-reads without polling.
 */
export class GroupLedgerStore {
  private static instance: GroupLedgerStore | null = null

  static get(storage?: IStorageAdapter, lock?: StorageLock): GroupLedgerStore {
    if (!GroupLedgerStore.instance) {
      if (!storage) throw new Error("First call to get requires a storage adapter")
      GroupLedgerStore.instance = new GroupLedgerStore(storage, lock)
    }
    return GroupLedgerStore.instance
  }

  /** Test seam — drops the singleton. */
  static resetForTests(): void {
    GroupLedgerStore.instance = null
  }

  private listeners = new Set<(groupId: string) => void>()

  constructor(private storage: IStorageAdapter, private lock?: StorageLock) {}

  private key(groupId: string): string {
    return `${GROUP_LEDGER_STORAGE_PREFIX}${groupId.toLowerCase()}`
  }

  private mutate<T>(fn: () => Promise<T>): Promise<T> {
    return this.lock ? this.lock(fn) : fn()
  }

  private async readRaw(groupId: string): Promise<StoredLedger> {
    const raw = await this.storage.getItem(this.key(groupId))
    if (!raw) return emptyLedger()
    try {
      const parsed = JSON.parse(raw) as Partial<StoredLedger>
      const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
      return {
        expenses: list(parsed?.expenses),
        voids: list(parsed?.voids),
        rounds: list(parsed?.rounds),
        settled: list(parsed?.settled),
      }
    } catch {
      return emptyLedger()
    }
  }

  private async write(groupId: string, ledger: StoredLedger): Promise<void> {
    await this.storage.setItem(this.key(groupId), JSON.stringify(ledger))
    for (const listener of this.listeners) listener(groupId.toLowerCase())
  }

  subscribe(listener: (groupId: string) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** The whole ledger with voids applied. */
  async list(groupId: string): Promise<GroupLedgerView> {
    const stored = await this.readRaw(groupId)
    let malformed = 0
    const keep = <T>(rows: unknown[], decode: (row: unknown) => T | null): T[] => {
      const out: T[] = []
      for (const row of rows) {
        const decoded = decode(row)
        if (decoded === null) malformed += 1
        else out.push(decoded)
      }
      return out
    }

    const expenses = keep(stored.expenses, decodeExpense)
    const voids = keep(stored.voids, decodeVoid)
    const rounds = keep(stored.rounds, decodeRound)
    const settled = keep(stored.settled, decodeSettled)

    // Only the member who recorded an entry can retract it.
    const retracted = new Set(
      voids.map((entry) => `${entry.expenseId}:${normalizeGroupTag(entry.recordedBy)}`),
    )
    const isVoided = (expense: GroupExpense): boolean =>
      retracted.has(`${expense.id}:${normalizeGroupTag(expense.recordedBy)}`)

    const byTime = (a: { recordedAt: number; id: string }, b: { recordedAt: number; id: string }) =>
      a.recordedAt === b.recordedAt
        ? a.id < b.id
          ? -1
          : a.id > b.id
          ? 1
          : 0
        : a.recordedAt - b.recordedAt

    return {
      expenses: expenses.filter((e) => !isVoided(e)).sort(byTime),
      voided: expenses.filter(isVoided).sort(byTime),
      voids,
      rounds: rounds.sort((a, b) => a.proposedAt - b.proposedAt),
      settled,
      malformed,
    }
  }

  /** Live expenses only — the input `groupNets` expects. */
  async listExpenses(groupId: string): Promise<GroupExpense[]> {
    return (await this.list(groupId)).expenses
  }

  private async append(
    groupId: string,
    bucket: keyof StoredLedger,
    row: object,
    isDuplicate: (existing: unknown) => boolean,
  ): Promise<{ inserted: boolean }> {
    return this.mutate(async () => {
      const stored = await this.readRaw(groupId)
      if (stored[bucket].some(isDuplicate)) return { inserted: false }
      stored[bucket].push(encode(row))
      await this.write(groupId, stored)
      return { inserted: true }
    })
  }

  /** Insert unless an expense with this id is already recorded. */
  async addExpense(groupId: string, expense: GroupExpense): Promise<{ inserted: boolean }> {
    return this.append(groupId, "expenses", expense, (row) => decodeExpense(row)?.id === expense.id)
  }

  /** Insert unless this member has already voided this entry. */
  async addVoid(groupId: string, entry: GroupExpenseVoid): Promise<{ inserted: boolean }> {
    const mine = `${entry.expenseId}:${normalizeGroupTag(entry.recordedBy)}`
    return this.append(groupId, "voids", entry, (row) => {
      const existing = decodeVoid(row)
      return (
        !!existing && `${existing.expenseId}:${normalizeGroupTag(existing.recordedBy)}` === mine
      )
    })
  }

  /** Insert unless this round is already stored. A repeat proposal is a no-op, never a second
   * demand for money. */
  async addRound(groupId: string, round: GroupSettlementRound): Promise<{ inserted: boolean }> {
    return this.append(groupId, "rounds", round, (row) => decodeRound(row)?.round === round.round)
  }

  /** Insert unless this edge of this round is already marked paid. The edge must name its round. */
  async addSettledEdge(
    groupId: string,
    edge: GroupSettledEdge & { round: string },
  ): Promise<{ inserted: boolean }> {
    const key = settledEdgeKey(edge)
    return this.append(groupId, "settled", edge, (row) => {
      const existing = decodeSettled(row)
      return !!existing && settledEdgeKey({ round: existing.round ?? "", ...existing }) === key
    })
  }

  async clear(groupId: string): Promise<void> {
    await this.mutate(async () => {
      await this.storage.removeItem(this.key(groupId))
      for (const listener of this.listeners) listener(groupId.toLowerCase())
    })
  }
}
