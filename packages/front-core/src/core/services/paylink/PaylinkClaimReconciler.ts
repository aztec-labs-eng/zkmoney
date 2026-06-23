import type { PaylinkTransaction, Transaction } from "src/types"
import { TransactionStorage } from "../../storages/TransactionStorage"
import { globalEventEmitter } from "../GlobalEventEmitter"
import { isRefundInFlight } from "./refundInFlight"

/**
 * Creator-side detection of off-device paylink claims.
 *
 * The on-chain primitive (`isPaylinkClaimed`) only proves the paylink note's
 * nullifier was SPENT — claim, refund-pre-claim, and refund-post-claim all spend
 * the same note. So a spent candidate is treated as a recipient claim ONLY when
 * no local refund signal is present. The candidate filter (and the serialized
 * write predicate) exclude rows that are already refunded or have a refund in
 * flight; completed refunds are excluded for free because the refund flow scrubs
 * the row's `paylink` (and a candidate must carry a decodable `paylink`).
 *
 * `isClaimed` is written monotonically and the `paylinkClaimed` event fires only
 * on the genuine unclaimed -> claimed transition (the serialized update returns
 * `true` exactly once).
 *
 * The actual nullifier read is injected as `checkSpent` so this front-core
 * service never constructs the SDK `PaylinkService` (strict layering); the
 * wallet-mobile mount supplies it.
 */

/** Maps a candidate row's `txHash` to whether its note is spent on-chain. */
export type CheckSpent = (rows: PaylinkTransaction[]) => Promise<Map<string, boolean>>

/** Storage surface the reconciler needs — satisfied by `TransactionStorage`. */
export interface ReconcilerStorage {
  getTransactions(): Promise<Transaction[]>
  updateTransaction(
    predicate: (tx: Transaction) => boolean,
    updater: (tx: Transaction) => void,
  ): Promise<boolean>
}

export interface PaylinkClaimReconcilerDeps {
  /** Injected on-chain spend check (one batched read per call). */
  checkSpent: CheckSpent
  /** Defaults to the `TransactionStorage` singleton. */
  storage?: ReconcilerStorage
  /** Active account at the time of the sweep; used to drop writes after a switch. */
  getActiveAccount?: () => string | undefined
}

function isPaylinkRow(tx: Transaction): tx is PaylinkTransaction {
  return (tx as PaylinkTransaction).emailPaymentAction !== undefined
}

/**
 * A creator PAY row eligible for a claim recheck: not already claimed/refunded,
 * not mid-refund, still carrying the refund material, and with a confirmed
 * create `txHash` (a blank `txHash` would yield a colliding dedup id downstream).
 *
 * Note: the `"Pay To Email"` action covers direct + email creator rows. Twitter
 * (`paylinkTwitter`) / name (`paylinkZKPName`) row coverage is verified by the
 * Unit 6 gate; broaden this predicate if those rows use a different action.
 */
function isCandidate(row: PaylinkTransaction): boolean {
  return (
    row.emailPaymentAction === "Pay To Email" &&
    !row.isClaimed &&
    !row.isRefunded &&
    !!row.paylink &&
    !!row.taggingSecret &&
    !!row.payToEmailSecret &&
    !!row.txHash &&
    !isRefundInFlight(row.payToEmailSecret)
  )
}

export class PaylinkClaimReconciler {
  private readonly checkSpent: CheckSpent
  private readonly storage: ReconcilerStorage
  private readonly getActiveAccount?: () => string | undefined

  constructor(deps: PaylinkClaimReconcilerDeps) {
    this.checkSpent = deps.checkSpent
    this.storage = deps.storage ?? TransactionStorage.get()
    this.getActiveAccount = deps.getActiveAccount
  }

  /** Sweep all creator PAY rows. Never throws. */
  public async reconcile(): Promise<void> {
    try {
      const candidates = (await this.storage.getTransactions())
        .filter(isPaylinkRow)
        .filter(isCandidate)
      await this.reconcileCandidates(candidates)
    } catch (error) {
      console.warn("[PaylinkClaimReconciler] reconcile failed:", error)
    }
  }

  /** Recheck a single row by `txHash` (the detail-open / tap path). Never throws. */
  public async reconcileTxHash(txHash: string): Promise<void> {
    try {
      const row = (await this.storage.getTransactions())
        .filter(isPaylinkRow)
        .find((r) => r.txHash === txHash && isCandidate(r))
      if (row) await this.reconcileCandidates([row])
    } catch (error) {
      console.warn("[PaylinkClaimReconciler] reconcileTxHash failed:", txHash, error)
    }
  }

  private async reconcileCandidates(candidates: PaylinkTransaction[]): Promise<void> {
    if (candidates.length === 0) return
    const accountAtStart = this.getActiveAccount?.()

    let spent: Map<string, boolean>
    try {
      spent = await this.checkSpent(candidates)
    } catch (error) {
      // Best-effort: a failed batched read leaves every row unchanged.
      console.warn("[PaylinkClaimReconciler] checkSpent failed:", error)
      return
    }

    for (const row of candidates) {
      if (spent.get(row.txHash) !== true) continue
      // Account-switch guard: an in-flight sweep must not write to a row after
      // the active account changed out from under it.
      if (accountAtStart !== undefined && this.getActiveAccount?.() !== accountAtStart) return
      try {
        // The serialized update re-checks the live row, so a refund that started
        // between the read and this write (the claim-vs-refund race) aborts the
        // flip. Returns `true` only on the genuine unclaimed -> claimed transition.
        const flipped = await this.storage.updateTransaction(
          (tx) =>
            isPaylinkRow(tx) &&
            tx.txHash === row.txHash &&
            !tx.isClaimed &&
            !tx.isRefunded &&
            !isRefundInFlight(tx.payToEmailSecret ?? ""),
          (tx) => {
            ;(tx as PaylinkTransaction).isClaimed = true
          },
        )
        if (flipped) globalEventEmitter.emitPaylinkClaimed({ txHash: row.txHash })
      } catch (error) {
        console.warn("[PaylinkClaimReconciler] row flip failed:", row.txHash, error)
      }
    }
  }
}
