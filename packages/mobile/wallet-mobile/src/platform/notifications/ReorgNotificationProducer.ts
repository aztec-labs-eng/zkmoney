/**
 * ReorgNotificationProducer — in-app alerts for reorg outcomes.
 *
 * Consumes the ReorgMonitor's `ConfirmationOutcome`s. Ids are keyed (txHash,
 * outcome-kind, reorgEpoch) so `createIfAbsent` gives fire-once per episode
 * across restarts and replays — a later reorg episode (higher epoch) mints a
 * fresh alert.
 *
 * Alert semantics: `failed` / `grace-expired` → payment-failed alert;
 * `re-confirmed {hadAlerted:true}` → corrective notice; `exit-required` →
 * freeze notice routing to the withdrawal flow (never retry-framed);
 * `demoted`, `re-confirmed {hadAlerted:false}`, `finalized` → silence.
 */

import { canonicalTokenSymbol } from "@obsidion/front-core"
import type { ConfirmationOutcome, Transaction } from "@obsidion/front-core"
import type { NativeTxDetailDTO } from "../../../modules/native-ui"

import {
  AppNotificationStore,
  type AppNotificationEntry,
  type CreateAppNotificationInput,
  type ReorgNotificationTarget,
} from "./AppNotificationStore"
import type { NotificationProducer } from "./NotificationProducer"
import {
  notificationTargetRegistry,
  type NotificationTargetRegistry,
  type ResolvedNotificationTarget,
} from "./notificationTargetRegistry"

const PRODUCER_ID = "reorg"

/** Pure outcome → notification mapping; null means no user-facing notification. */
export function reorgNotificationInput(
  outcome: ConfirmationOutcome,
  timestampMs: number,
): CreateAppNotificationInput | null {
  const hash = outcome.txHash.toLowerCase()
  const target: ReorgNotificationTarget = { type: "reorg.txDetail", txHash: outcome.txHash }
  const base = { producer: PRODUCER_ID, domain: "reorg", sourceId: hash, timestampMs, target }

  switch (outcome.type) {
    case "failed":
    case "grace-expired":
      return {
        ...base,
        id: `reorg:failed:${hash}:${outcome.reorgEpoch ?? 0}`,
        title: "Payment failed",
        description: "Your transaction was reversed by the network and did not complete",
        systemIcon: "exclamationmark.triangle",
        severity: "error",
      }
    case "re-confirmed":
      if (!outcome.hadAlerted) return null
      return {
        ...base,
        id: `reorg:reconfirmed:${hash}:${outcome.reorgEpoch ?? 0}`,
        title: "Payment confirmed",
        description: "A payment we reported as failed was confirmed after all — no action needed",
        systemIcon: "checkmark.circle",
        severity: "success",
      }
    case "exit-required":
      return {
        ...base,
        id: `reorg:exit:${hash}`,
        title: "Withdrawal required",
        description:
          "The network froze before this transaction was proven. Recover the funds via the withdrawal flow",
        systemIcon: "lock.shield",
        severity: "error",
      }
    default:
      return null
  }
}

export interface ReorgNotificationProducerOptions {
  notificationStore: AppNotificationStore
  /** Optional live outcome source for `start()`; the mount instead feeds `handleOutcome` directly. */
  subscribeToOutcomes?: (listener: (outcome: ConfirmationOutcome) => void) => () => void
  /** Test seam; defaults to `Date.now`. */
  now?: () => number
}

export class ReorgNotificationProducer implements NotificationProducer {
  readonly id = PRODUCER_ID

  private static instance: ReorgNotificationProducer | null = null

  static getOrCreate(opts: ReorgNotificationProducerOptions): ReorgNotificationProducer {
    if (!ReorgNotificationProducer.instance) {
      ReorgNotificationProducer.instance = new ReorgNotificationProducer(opts)
    }
    return ReorgNotificationProducer.instance
  }

  static resetForTests(): void {
    ReorgNotificationProducer.instance?.stop()
    ReorgNotificationProducer.instance = null
  }

  private readonly opts: ReorgNotificationProducerOptions
  private readonly now: () => number
  private unsubscribe: (() => void) | null = null
  private processChain: Promise<void> = Promise.resolve()

  constructor(opts: ReorgNotificationProducerOptions) {
    this.opts = opts
    this.now = opts.now ?? Date.now
  }

  start(): void {
    if (this.unsubscribe) return
    this.unsubscribe =
      this.opts.subscribeToOutcomes?.((outcome) => this.handleOutcome(outcome)) ?? (() => {})
  }

  stop(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
  }

  async flush(): Promise<void> {
    await this.processChain
  }

  /** Shared entry for tracker events and the reconcile pass's `onOutcome`. */
  handleOutcome(outcome: ConfirmationOutcome): void {
    const input = reorgNotificationInput(outcome, this.now())
    if (!input) return
    this.processChain = this.processChain
      .catch(() => undefined)
      .then(async () => {
        try {
          await this.opts.notificationStore.createIfAbsent(input)
        } catch (err) {
          console.warn("[ReorgNotificationProducer] createIfAbsent failed:", err)
        }
      })
  }
}

// ───────────────────────────────────────────────────────────────────────────
// reorg.txDetail resolver (colocated)
// ───────────────────────────────────────────────────────────────────────────

function isReorgTarget(target: AppNotificationEntry["target"]): target is ReorgNotificationTarget {
  return target.type === "reorg.txDetail"
}

/**
 * Minimal generic projection: reorg outcomes can hit any txHash-bearing row
 * kind, so this maps the shared Base fields only. The Swift detail sheet
 * degrades gracefully on missing kind-specific data.
 */
export function buildReorgTxDetailDTO(tx: Transaction): NativeTxDetailDTO {
  const token = (tx as { token?: { amount: number; symbol: string } }).token
  // BaseTransaction.kind is wider than the DTO's flowKind union.
  const flowKind =
    tx.kind === "send" || tx.kind === "withdraw" || tx.kind === "paylink-create"
      ? tx.kind
      : undefined
  return {
    id: tx.txHash,
    kind: "transferSent",
    counterparty: (tx as { to?: string }).to ?? "",
    amountFormatted: token ? `${token.amount} ${canonicalTokenSymbol(token.symbol)}` : "",
    createdOn: new Date(tx.timestamp).toLocaleString(),
    transactionId: tx.txHash,
    state: { kind: tx.status === "pending" ? "pending" : "completed" },
    steps: [],
    flowKind,
    highLevelStatus:
      tx.status === "failed" ? "failed" : tx.status === "success" ? "successful" : "pending",
    bottomAction: "none",
  }
}

export function resolveReorgNotificationTarget(
  notification: AppNotificationEntry,
  transactions: Transaction[],
  /**
   * Withdrawal-originated outcomes (dropped burn, freeze sweep) carry the burn's L2 hash but
   * live in WithdrawalStorage, not TransactionStorage. The registration site injects this
   * lookup (it owns the storage adapter); without it those targets resolve to null.
   */
  resolveWithdrawalDetail?: (txHash: string) => NativeTxDetailDTO | null,
): ResolvedNotificationTarget | null {
  if (!isReorgTarget(notification.target)) return null
  const txHash = notification.target.txHash.toLowerCase()
  const tx = transactions.find((t) => (t.txHash ?? "").toLowerCase() === txHash)
  if (tx) return { type: "txDetail", detail: buildReorgTxDetailDTO(tx) }
  const withdrawalDetail = resolveWithdrawalDetail?.(txHash)
  return withdrawalDetail ? { type: "txDetail", detail: withdrawalDetail } : null
}

export function registerReorgNotificationTargets(
  registry: NotificationTargetRegistry = notificationTargetRegistry,
  resolveWithdrawalDetail?: (txHash: string) => NativeTxDetailDTO | null,
): void {
  registry.register("reorg.txDetail", (notification, context) =>
    resolveReorgNotificationTarget(
      notification,
      context.transactions ?? [],
      resolveWithdrawalDetail,
    ),
  )
}
