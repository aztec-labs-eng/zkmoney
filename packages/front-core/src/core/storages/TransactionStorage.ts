import { QueueStatus, TokenActionEnum } from "@obsidion/sdk"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { TxHash, TxStatus } from "@aztec/stdlib/tx"
import { assert } from "ts-essentials"
import {
  Transaction,
  TokenInTxService,
  TransactionStatus,
  TokenAction,
  EmailPaymentAction,
  TokenTransaction,
  FaucetTransaction,
  EmailPaymentTransaction,
  AccountCreationTransaction,
  AccountCreationAction,
  ContractCallTransaction,
  FaucetAction,
  AccountActions,
} from "src/types"
import {
  TransactionTracker,
  TransactionQueueItem,
  createTransactionObject,
  TRANSACTION_PROGRESS,
  TRANSACTION_STATUS,
  QUEUE_STATUS,
  LOG_PREFIX,
  TRANSACTION_ACTIONS,
} from "../services/transactions"
import { globalEventEmitter } from "../services"
import { AccountStorage } from "./AccountStorage"
import { NetworkStorage } from "./NetworkStorage"
import type { IStorageAdapter } from "./adapter"
import { TRANSACTIONS_STORAGE_KEY } from "./constants"

/**
 * Persistent store for the wallet's transaction history. Mirrors the shape of
 * the other storage classes in this directory: singleton, `IStorageAdapter`-
 * backed, validates and wipes corrupt JSON.
 *
 * Replaces the prior `TransactionStore` static helper, which mutated
 * `AccountState.transactions` via `AccountStorage`. The split is twofold:
 * (1) transactions are no longer keyed by account because the wallet supports
 * one account per device, and (2) tx writes no longer fire `accountUpdated`
 * — they fire the dedicated `transactionsUpdated` event so consumers can
 * subscribe without churn from identity-only changes.
 *
 * One-time migration: on first load when this key is empty, lift any
 * surviving `transactions[]` field off the persisted `AccountState` blob via
 * `AccountStorage.consumeLegacyTransactions` and seed it here.
 */
export class TransactionStorage {
  private static instance: TransactionStorage | null = null
  private storage: IStorageAdapter
  private legacyMigrationAttempted = false

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): TransactionStorage {
    if (!TransactionStorage.instance) {
      if (!storage) {
        throw new Error("First call to getInstance requires parameter")
      }
      TransactionStorage.instance = new TransactionStorage(storage)
    }
    return TransactionStorage.instance
  }

  private async loadTransactions(): Promise<Transaction[]> {
    const raw = await this.storage.getItem(TRANSACTIONS_STORAGE_KEY)
    if (raw === null) {
      if (!this.legacyMigrationAttempted) {
        this.legacyMigrationAttempted = true
        const legacy = await AccountStorage.get().consumeLegacyTransactions()
        if (legacy && legacy.length > 0) {
          await this.saveTransactions(legacy, { emit: false })
          return legacy
        }
      }
      return []
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      await this.storage.removeItem(TRANSACTIONS_STORAGE_KEY)
      return []
    }

    if (!Array.isArray(parsed)) {
      await this.storage.removeItem(TRANSACTIONS_STORAGE_KEY)
      return []
    }

    // Back-compat (U10): legacy records pre-date the `kind` field. Default
    // them to `'send'` on read so consumers can switch on `kind` without
    // first checking for `undefined`.
    return (parsed as Transaction[]).map((tx) =>
      tx.kind === undefined ? ({ ...tx, kind: "send" } as Transaction) : tx,
    )
  }

  private async saveTransactions(
    transactions: Transaction[],
    opts: { emit?: boolean } = { emit: true },
  ): Promise<void> {
    await this.storage.setItem(TRANSACTIONS_STORAGE_KEY, JSON.stringify(transactions))
    if (opts.emit !== false) {
      globalEventEmitter.emitTransactionsUpdated()
    }
  }

  /**
   * Raw read of the persisted transaction list.
   *
   * Pre-U10 this method also called `checkTxStatusFromNode` internally as a
   * UI-read-path lazy poll. That bypass was removed (R20 + plan round-9
   * BLOCKER #1 / round-11 MUST-FIX): every direct caller (`useTransactions`
   * and friends) implicitly probed the Aztec node and patched terminal
   * status without going through `TxLifecycleService`, undermining the
   * `TxRaceStorage` canonicalization and the stale-tick race-creation
   * guard. The unified 1Hz polling loop owned by `TxLifecycleService` is
   * the sole authority for terminal-status writes from the polling path;
   * UI reads do not touch the network.
   */
  public async getTransactions(): Promise<Transaction[]> {
    return await this.loadTransactions()
  }

  public async clearTransactions(): Promise<void> {
    await this.saveTransactions([])
  }

  /**
   * Find a single transaction by predicate and apply an in-place update. Returns
   * `true` if a match was found and persisted; `false` otherwise. The updater
   * mutates the matched record directly — callers do not return a new object.
   */
  public async updateTransaction(
    predicate: (tx: Transaction) => boolean,
    updater: (tx: Transaction) => void,
  ): Promise<boolean> {
    const transactions = await this.loadTransactions()
    const idx = transactions.findIndex(predicate)
    if (idx < 0) return false
    updater(transactions[idx])
    await this.saveTransactions(transactions)
    return true
  }

  /**
   * Map a terminal `QueueStatus` to its legacy tri-state `TransactionStatus`
   * counterpart. CANCELLED maps to "failed" (no on-chain effect for the
   * original tx); REPLACED maps to "success" (a successor tx took its place).
   * SUCCESS maps to "success", FAILED to "failed".
   */
  private static legacyStatusFor(status: QueueStatus): TransactionStatus {
    return status === QueueStatus.SUCCESS || status === QueueStatus.REPLACED
      ? "success"
      : "failed"
  }

  /**
   * Update a transaction by its `txHash` to a terminal state. Single-writer
   * fan-in for `TxLifecycleService` (C4 — cancel-tx review): with the lazy
   * `getTransactions` poller removed in U10, the only remaining writer of
   * terminal status is the unified 1Hz lifecycle loop. This method preserves
   * the same monotonicity guard as `updateTransactionCompletion`: once a row
   * has reached `CANCELLED`/`REPLACED`, a subsequent `SUCCESS`/`FAILED`
   * write is a no-op (the eager hook write of CANCELLED is treated as the
   * source of truth).
   *
   * Returns `true` if a row was matched and persisted; `false` otherwise.
   * `txHash` matching is case-insensitive.
   */
  public async updateByTxHash(
    txHash: string,
    status:
      | QueueStatus.SUCCESS
      | QueueStatus.FAILED
      | QueueStatus.CANCELLED
      | QueueStatus.REPLACED,
    completionTime: number = Date.now(),
  ): Promise<boolean> {
    // U1 (async-send synth-row): pre-submit rows persist with `txHash: ""` until the real
    // hash returns from `wallet.sendTx`. An empty target would lower-case-match every
    // synth row in the table — including unrelated in-flight ops — and rewrite their
    // detailedStatus to a terminal value. Bail before that happens.
    if (txHash === "") return false
    const target = txHash.toLowerCase()
    const transactions = await this.loadTransactions()
    const idx = transactions.findIndex(
      (tx) => (tx.txHash ?? "").toLowerCase() === target,
    )
    if (idx < 0) return false

    const existing = transactions[idx]
    const existingDetailed = existing.detailedStatus as QueueStatus | undefined
    if (
      (existingDetailed === QueueStatus.CANCELLED ||
        existingDetailed === QueueStatus.REPLACED) &&
      (status === QueueStatus.SUCCESS || status === QueueStatus.FAILED)
    ) {
      return true
    }

    transactions[idx] = {
      ...existing,
      timestamp: completionTime,
      endTime: completionTime,
      status: TransactionStorage.legacyStatusFor(status),
      detailedStatus: status,
      progress: TRANSACTION_PROGRESS.COMPLETE,
      queueId: undefined,
    }
    await this.saveTransactions(transactions)
    return true
  }

  /**
   * Update all transactions tagged with an active queueId so their persisted
   * state reflects the latest tracker queue snapshot.
   */
  public async updateActiveTransactionsFromQueue(queue: TransactionQueueItem[]): Promise<void> {
    if (queue.length === 0) return

    const transactions = await this.loadTransactions()
    const activeTxIds = transactions
      .filter((tx) => tx.queueId)
      .map((tx) => tx.queueId as string)
    if (activeTxIds.length === 0) return

    let hasUpdates = false

    transactions.forEach((tx, index) => {
      if (!tx.queueId) return
      const queueItem = queue.find((item) => item.id === tx.queueId)
      if (!queueItem) return

      const mappedStatus: TransactionStatus =
        queueItem.status === QUEUE_STATUS.SUCCESS
          ? TRANSACTION_STATUS.SUCCESS
          : queueItem.status === QUEUE_STATUS.FAILED
          ? TRANSACTION_STATUS.FAILED
          : TRANSACTION_STATUS.PENDING

      const needsUpdate =
        tx.status !== mappedStatus ||
        tx.detailedStatus !== queueItem.status ||
        tx.progress !== queueItem.progress ||
        (tx.error !== queueItem.error &&
          !(tx.error === null && queueItem.error === undefined) &&
          !(tx.error === undefined && queueItem.error === null)) ||
        (queueItem.txHash && tx.txHash !== queueItem.txHash)

      if (!needsUpdate) return

      console.log(
        `${LOG_PREFIX} Updating active transaction:`,
        tx.queueId,
        "status:",
        queueItem.status,
      )

      transactions[index] = {
        ...tx,
        status: mappedStatus,
        detailedStatus: queueItem.status as QueueStatus,
        progress: queueItem.progress,
        error: queueItem.error,
        txHash: queueItem.txHash || tx.txHash,
        endTime: queueItem.endTime,
      }

      hasUpdates = true
    })

    if (hasUpdates) {
      await this.saveTransactions(transactions)
    }
  }

  public async addTokenTransaction(
    action: TokenAction,
    token: TokenInTxService | null,
    status: TransactionStatus,
    txHash?: string,
    recipient?: string,
    queueId?: string,
    hasUnknownAmount?: boolean,
  ): Promise<void> {
    assert(token, "Token must be provided")
    assert(action === TokenActionEnum.SEND, "Action must be a valid token action")

    console.log(`${LOG_PREFIX} Adding token transaction:`, {
      action,
      tokenSymbol: token.symbol,
      tokenAddress: token.address,
      amount: token.amount,
      hasUnknownAmount,
      txHash,
    })

    const queueItem = queueId ? this.findQueueItem(queueId) : undefined

    if (hasUnknownAmount) {
      console.log(`${LOG_PREFIX} Setting hasUnknownAmount flag to true for`, token.symbol)
      token.hasUnknownAmount = true
    }

    await this._addTransaction({
      action,
      token,
      timestamp: Date.now(),
      status,
      txHash,
      to: recipient,
      queueId,
      detailedStatus: queueItem?.status as QueueStatus | undefined,
      progress: queueItem?.progress,
      error: queueItem?.error,
      startTime: queueItem?.startTime,
      endTime: queueItem?.endTime,
      estimatedDuration: queueItem?.estimatedDuration,
    })
  }

  /**
   * Append a synthetic pre-submit row for a send tx. Created at Confirm tap so
   * the activity feed shows a Pending row before `wallet.sendTx` returns. The
   * row holds the user-visible recipient and amount but no `txHash` yet —
   * `patchTxHashForQueue` writes that once submit returns. The persisted
   * `operationId` lets the in-memory queue→storage write-through bridge in
   * `TxLifecycleService` correlate live `proving-progress` stage events back
   * to this row.
   *
   * Persists immediately and emits `transactionsUpdated` via `saveTransactions`,
   * so the activity feed re-renders synchronously at Confirm tap.
   */
  public async addPreSubmitTokenTransaction(
    queueId: string,
    operationId: string,
    token: TokenInTxService,
    recipient: string,
  ): Promise<void> {
    const now = Date.now()
    await this._addTransaction({
      action: TokenActionEnum.SEND as TokenAction,
      token,
      timestamp: now,
      status: TRANSACTION_STATUS.PENDING as TransactionStatus,
      txHash: "",
      to: recipient,
      queueId,
      operationId,
      detailedStatus: QueueStatus.PENDING,
      progress: 0,
      startTime: now,
      kind: "send",
    })
  }

  /**
   * Patch the persisted `txHash` for a synth-row keyed by `queueId`. Called
   * from `TxLifecycleService` immediately after `wallet.sendTx` returns the
   * real hash. Idempotent — re-issuing the same patch is a no-op.
   */
  public async patchTxHashForQueue(queueId: string, txHash: string): Promise<boolean> {
    return this.updateTransaction(
      (tx) => tx.queueId === queueId && (!tx.txHash || tx.txHash === ""),
      (tx) => {
        tx.txHash = txHash
      },
    )
  }

  /**
   * Patch the persisted `detailedStatus` (and the legacy tri-state `status`
   * mirror, when crossing into terminal territory) for a synth-row keyed by
   * `queueId`. The in-memory bridge in `TxLifecycleService` calls this when
   * `provingProgress` emits a stage transition so the activity feed picks up
   * `simulating → witgen → proving → mining` without a polling-loop tick.
   *
   * Pre-terminal stages (`SIMULATING`/`PROVING`/`MINING`) are not mirrored to
   * `status` because the legacy tri-state has no slot for them — the row
   * stays `"pending"` until a terminal queue status arrives via
   * `updateTransactionCompletion` or `updateByTxHash`.
   */
  public async patchDetailedStatusForQueue(
    queueId: string,
    status: QueueStatus,
  ): Promise<boolean> {
    return this.updateTransaction(
      (tx) => tx.queueId === queueId,
      (tx) => {
        tx.detailedStatus = status
      },
    )
  }

  public async addFaucetTransaction(
    token: TokenInTxService | null,
    status: TransactionStatus,
    txHash: string,
    queueId?: string,
  ): Promise<void> {
    assert(token, "Token must be provided")

    console.log(`${LOG_PREFIX} Adding faucet transaction:`, {
      tokenSymbol: token.symbol,
      tokenAddress: token.address,
      amount: token.amount,
      txHash,
    })

    const queueItem = queueId ? this.findQueueItem(queueId) : undefined

    await this._addTransaction({
      action: TRANSACTION_ACTIONS.FAUCET as FaucetAction,
      token,
      timestamp: Date.now(),
      status,
      txHash,
      queueId,
      detailedStatus: queueItem?.status as QueueStatus | undefined,
      progress: queueItem?.progress,
      error: queueItem?.error,
      startTime: queueItem?.startTime,
      endTime: queueItem?.endTime,
      estimatedDuration: queueItem?.estimatedDuration,
      description: "Received tokens from faucet",
    })
  }

  public async createEmailPaymentTransaction(
    queueId: string,
    txHash: string,
    emailAction: EmailPaymentAction,
    token?: TokenInTxService | null,
    recipient?: string,
    payToEmailSecret?: string,
    obsidionAccountAddress?: string,
    partialAddress?: string,
    tokenAddress?: string,
    paylink?: string,
  ): Promise<void> {
    const queueItem = this.findQueueItem(queueId)
    if (!queueItem) {
      console.log(`${LOG_PREFIX} Queue item not found:`, queueId)
      return
    }

    await this._addTransaction({
      emailPaymentAction: emailAction,
      token: token || undefined,
      timestamp: queueItem.startTime,
      status: TRANSACTION_STATUS.PENDING as TransactionStatus,
      txHash: txHash || "",
      to: recipient,
      queueId,
      detailedStatus: queueItem.status as QueueStatus,
      progress: queueItem.progress,
      startTime: queueItem.startTime,
      estimatedDuration: queueItem.estimatedDuration,
      description: queueItem.description,
      payToEmailSecret,
      obsidionAccountAddress,
      partialAddress,
      tokenAddress,
      paylink,
    })
  }

  /**
   * Mark a tx complete by queueId. Strips `queueId` so the tracker no longer
   * considers the record active.
   *
   * Widened in U7 to accept `CANCELLED` and `REPLACED` so the cancel/speed-up
   * race classifier can write the right terminal status. Adds a light-weight
   * monotonicity guard: once the row has reached `CANCELLED` or `REPLACED`, a
   * later `SUCCESS`/`FAILED` write from a stale polling-loop tick is a no-op
   * (the eager hook write of CANCELLED is treated as the source of truth).
   * Defensive — coexists with the eager `completeTransaction` calls from
   * send-screen hooks (`usePaymentFlow.ts:251`) and the polling-driven writes
   * from `TxLifecycleService`.
   */
  public async updateTransactionCompletion(
    queueId: string,
    status:
      | QueueStatus.SUCCESS
      | QueueStatus.FAILED
      | QueueStatus.CANCELLED
      | QueueStatus.REPLACED = QueueStatus.SUCCESS,
    completionTime: number = Date.now(),
  ): Promise<void> {
    const transactions = await this.loadTransactions()
    const txIndex = transactions.findIndex((tx) => tx.queueId === queueId)
    if (txIndex < 0) return

    // Monotonicity: once CANCELLED/REPLACED is written, ignore subsequent
    // SUCCESS/FAILED writes. The cancel/speed-up race terminal classification
    // takes precedence over a stale polling-loop SUCCESS observation racing
    // against it.
    const existing = transactions[txIndex]
    const existingDetailed = existing.detailedStatus as QueueStatus | undefined
    if (
      (existingDetailed === QueueStatus.CANCELLED ||
        existingDetailed === QueueStatus.REPLACED) &&
      (status === QueueStatus.SUCCESS || status === QueueStatus.FAILED)
    ) {
      return
    }

    // Legacy `TransactionStatus` is the narrow `"pending" | "success" | "failed"`
    // tri-state used by older UI rows. CANCELLED maps to "failed" (no-op
    // outcome from the user's perspective); REPLACED maps to "success" (a
    // successor tx took its place). The richer `detailedStatus` field carries
    // the precise QueueStatus for screens that wire R6/R7 rendering (U10).
    const legacyStatus: TransactionStatus =
      status === QueueStatus.SUCCESS || status === QueueStatus.REPLACED
        ? "success"
        : "failed"

    transactions[txIndex].timestamp = completionTime
    transactions[txIndex].endTime = completionTime
    transactions[txIndex].status = legacyStatus
    transactions[txIndex].detailedStatus = status
    transactions[txIndex].queueId = undefined
    await this.saveTransactions(transactions)
  }

  /**
   * Reconcile pending contract-call transactions against the Aztec node.
   * Operates on the supplied list, persists if anything changed, and returns
   * the (possibly updated) list to the caller.
   *
   * @deprecated — use `TxLifecycleService`'s unified polling loop instead.
   * This method has no callers in the merged-service design; it is retained
   * as an opt-in helper to reduce churn during U10. Phase N+1 may remove it
   * outright once we are confident no consumer needs it.
   */
  public async checkTxStatusFromNode(transactions: Transaction[]): Promise<Transaction[]> {
    const pendingTxs = transactions.filter(
      (tx) =>
        tx.status === TRANSACTION_STATUS.PENDING ||
        tx.detailedStatus === QueueStatus.PENDING ||
        tx.detailedStatus === QueueStatus.MINING,
    ) as ContractCallTransaction[]

    if (pendingTxs.length === 0) return transactions

    let mutated = false

    try {
      const network = await NetworkStorage.get().getNetwork()
      const node = createAztecNodeClient(network.nodeUrl)

      for (const tx of pendingTxs) {
        if (!tx.txHash) continue
        try {
          const txHash = TxHash.fromString(tx.txHash)
          const receipt = await node.getTxReceipt(txHash)

          if (receipt.status === TxStatus.CHECKPOINTED) {
            mutated =
              this.applyContractCallStatus(
                transactions,
                tx.txHash,
                TRANSACTION_STATUS.SUCCESS as "success",
              ) || mutated
          } else if (receipt.status === TxStatus.DROPPED) {
            mutated =
              this.applyContractCallStatus(
                transactions,
                tx.txHash,
                TRANSACTION_STATUS.FAILED as "failed",
              ) || mutated
          }
        } catch (error) {
          console.log(
            `${LOG_PREFIX} Could not get receipt for ${tx.txHash}:`,
            error instanceof Error ? error.message : error,
          )
        }
      }
    } catch (error) {
      console.error(`${LOG_PREFIX} Error checking contract call statuses:`, error)
    }

    if (mutated) {
      await this.saveTransactions(transactions)
    }

    return transactions
  }

  private applyContractCallStatus(
    transactions: Transaction[],
    txHash: string,
    status: "success" | "failed",
  ): boolean {
    const txIndex = transactions.findIndex((tx) => tx.txHash === txHash)
    if (txIndex < 0) return false

    const tx = transactions[txIndex]
    transactions[txIndex] = {
      ...tx,
      status,
      detailedStatus: status === "success" ? QUEUE_STATUS.SUCCESS : QUEUE_STATUS.FAILED,
      endTime: Date.now(),
      progress: TRANSACTION_PROGRESS.COMPLETE,
      queueId: undefined,
    }
    return true
  }

  // deprecated — retained for legacy callers; account-creation transactions are
  // no longer first-class. Will be removed once the last consumer is gone.
  public async addAccountCreationTransaction(
    action: AccountCreationAction,
    txHash: string,
    status: TransactionStatus = TRANSACTION_STATUS.PENDING as TransactionStatus,
    queueId?: string,
    accountAddress?: string,
    isDevMode?: boolean,
    hasEmail?: boolean,
    detailedStatus?: QueueStatus,
    progress?: number,
  ): Promise<void> {
    console.log(`${LOG_PREFIX} Adding account creation transaction:`, {
      action,
      txHash,
      status,
      queueId,
      accountAddress,
    })

    const queueItem = queueId ? this.findQueueItem(queueId) : undefined

    await this._addTransaction({
      action,
      timestamp: Date.now(),
      status,
      txHash,
      queueId,
      accountAddress,
      isDevMode,
      hasEmail,
      detailedStatus: detailedStatus || (queueItem?.status as QueueStatus | undefined),
      progress: progress || queueItem?.progress,
      startTime: queueItem?.startTime || Date.now(),
      estimatedDuration: queueItem?.estimatedDuration,
      description:
        action === AccountActions.CREATE_ACCOUNT ? "Account Created" : "Account Imported",
    })
  }

  private findQueueItem(queueId: string): TransactionQueueItem | undefined {
    return TransactionTracker.getInstance()
      .getQueue()
      .find((item) => item.id === queueId)
  }

  private async _addTransaction(
    params: Partial<
      | TokenTransaction
      | FaucetTransaction
      | EmailPaymentTransaction
      | AccountCreationTransaction
    >,
  ): Promise<void> {
    try {
      params.status = params.status
        ? params.status
        : (TRANSACTION_STATUS.PENDING as TransactionStatus)
      const transaction = createTransactionObject(params)
      if (!transaction) return

      const transactions = await this.loadTransactions()
      transactions.push(transaction)
      await this.saveTransactions(transactions)
    } catch (error) {
      console.error(`${LOG_PREFIX} Failed to create transaction:`, error)
      throw error
    }
  }
}
