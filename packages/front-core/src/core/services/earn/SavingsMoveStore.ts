import type { Address, Hex } from "viem"
import type { SavingsMove } from "../../../oxide/savingsMoves"
import type { IStorageAdapter } from "../../storages/adapter"

export interface SavingsDeploymentContext {
  chainId: number
  rollupVersion: string
  main: { portal: Address; l2Token: string; fromBlock: string }
  savings: { portal: Address; l2Token: string; fromBlock: string }
  factory: Address
  releaseExecutor: Address
  releaseBroadcaster: string
  escrowBroadcaster: string
  recoveryAccount: Address
}

export interface SavedSavingsMove {
  version: 1
  id: string
  createdAt: number
  operationId: string
  context: SavingsDeploymentContext
  move: SavingsMove
  portalCut: string
  sharePriceAtomic: string
  l2Tx?: Hex
  completedAt?: number
}

/** Durable recovery metadata. The injected adapter must remain bound to this wallet's scope. */
export class SavingsMoveStore {
  readonly storageKey: string
  private records: SavedSavingsMove[] = []
  private loaded = false
  private loading?: Promise<void>
  private writes: Promise<unknown> = Promise.resolve()
  private listeners = new Set<(records: SavedSavingsMove[]) => void>()

  constructor(private storage: IStorageAdapter, scope: string) {
    if (!scope.trim()) throw new Error("Savings storage needs a wallet and network scope")
    this.storageKey = `@obsidion/savings/live/v1/${encodeURIComponent(scope)}`
  }

  load(): Promise<void> {
    if (this.loaded) return Promise.resolve()
    if (!this.loading) {
      this.loading = this.storage
        .getItem(this.storageKey)
        .then((raw) => {
          const records: unknown = raw === null ? [] : JSON.parse(raw)
          if (!Array.isArray(records)) throw new Error("Invalid Savings move storage")
          for (const record of records) validateSavedMove(record)
          if (new Set(records.map((record) => record.id)).size !== records.length)
            throw new Error("Duplicate Savings move identity")
          this.records = records
          this.loaded = true
        })
        .finally(() => {
          this.loading = undefined
        })
    }
    return this.loading
  }

  list(): SavedSavingsMove[] {
    return structuredClone(this.records).sort((a, b) => b.createdAt - a.createdAt)
  }

  get(id: string): SavedSavingsMove | undefined {
    const record = this.records.find((r) => r.id === id)
    return record && structuredClone(record)
  }

  onListChanged(listener: (records: SavedSavingsMove[]) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Saved before runBurn signs. A duplicate intent is refused, never silently replaced. */
  create(record: SavedSavingsMove): Promise<void> {
    const copy = structuredClone(record)
    validateSavedMove(copy)
    return this.write((records) => {
      if (records.some((r) => r.id === copy.id || r.operationId === copy.operationId))
        throw new Error("Savings move already exists")
      return [...records, copy]
    })
  }

  /** Reconciliation cannot change the route, secrets, fee commitments or deployment context. */
  reconcile(
    id: string,
    update: {
      deposit?: SavingsMove["deposit"]
      recovered?: SavingsMove["recovered"]
      l2Tx?: Hex
      completedAt?: number
    },
  ): Promise<void> {
    const copy = structuredClone(update)
    return this.write((records) => {
      if (!records.some((r) => r.id === id)) throw new Error("Unknown Savings move")
      return records.map((record) => {
        if (record.id !== id) return record
        const next = {
          ...record,
          l2Tx: copy.l2Tx ?? record.l2Tx,
          completedAt: copy.completedAt ?? record.completedAt,
          move: {
            ...record.move,
            deposit: copy.deposit ?? record.move.deposit,
            recovered: copy.recovered ?? record.move.recovered,
          },
        }
        validateSavedMove(next)
        return next
      })
    })
  }

  private write(change: (records: SavedSavingsMove[]) => SavedSavingsMove[]): Promise<void> {
    const next = this.writes
      .catch(() => {})
      .then(async () => {
        await this.load()
        const records = change(this.records)
        await this.storage.setItem(this.storageKey, JSON.stringify(records))
        this.records = records
        for (const listener of this.listeners) {
          try {
            listener(this.list())
          } catch (error) {
            console.warn(error)
          }
        }
      })
    this.writes = next
    return next
  }
}

function validateSavedMove(value: unknown): asserts value is SavedSavingsMove {
  const record = value as SavedSavingsMove | null
  const atomic = (v: unknown) => typeof v === "string" && /^\d+$/.test(v)
  const address = (v: unknown) => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v)
  const field = (v: unknown) => typeof v === "string" && /^0x[0-9a-fA-F]{64}$/.test(v)
  const text = (v: unknown) => typeof v === "string" && v.length > 0
  const context = record?.context
  const move = record?.move
  if (
    !record ||
    record.version !== 1 ||
    !text(record.id) ||
    !text(record.operationId) ||
    !Number.isFinite(record.createdAt) ||
    !context ||
    !Number.isSafeInteger(context.chainId) ||
    context.chainId <= 0 ||
    !text(context.rollupVersion) ||
    !address(context.main?.portal) ||
    !field(context.main?.l2Token) ||
    !atomic(context.main?.fromBlock) ||
    !address(context.savings?.portal) ||
    !field(context.savings?.l2Token) ||
    !atomic(context.savings?.fromBlock) ||
    !address(context.factory) ||
    !address(context.releaseExecutor) ||
    !field(context.releaseBroadcaster) ||
    !field(context.escrowBroadcaster) ||
    !address(context.recoveryAccount) ||
    !move ||
    !["in", "out"].includes(move.direction) ||
    !text(move.withdrawalLocalId) ||
    !address(move.escrow) ||
    !field(move.nonce) ||
    !field(move.recipientCommitment) ||
    !atomic(move.amount) ||
    !atomic(move.releaseTip) ||
    !atomic(move.escrowTip) ||
    (move.proverTip !== undefined && !atomic(move.proverTip)) ||
    !atomic(record.portalCut) ||
    !atomic(record.sharePriceAtomic) ||
    (record.l2Tx !== undefined && !field(record.l2Tx)) ||
    (record.completedAt !== undefined && !Number.isFinite(record.completedAt)) ||
    (move.deposit !== undefined &&
      (!atomic(move.deposit.inboxIndex) ||
        !atomic(move.deposit.amount) ||
        typeof move.deposit.claimed !== "boolean")) ||
    (move.recovered !== undefined &&
      (!address(move.recovered.to) ||
        !Array.isArray(move.recovered.txHashes) ||
        !move.recovered.txHashes.every(field)))
  )
    throw new Error("Invalid Savings move; refusing to replace recovery metadata")
}
