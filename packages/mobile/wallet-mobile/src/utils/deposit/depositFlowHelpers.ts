/**
 * Pure helpers for the deposit flow. No React, no side effects — everything
 * here is trivially testable in isolation. Imported by `useDepositFlow`.
 *
 * Kept separate from the hook so the constants/formatters can be unit-tested
 * without pulling in a component tree, and so the hook file stays focused on
 * React wiring.
 */

import type {
  BridgeProgress,
  ProgressStep,
  ProgressStepKey,
  WalletHistoryTransaction,
} from "../../../modules/native-ui"
import { l1ExplorerTxBase, l2ExplorerTxEffectsBase } from "../explorer"
import type { DepositRecord } from "../../backend"
import type { WithdrawalRecord } from "../../backend/bridge"

// Fixed step pipeline for the L1→L2 stealth bridge. Order matters — the
// SwiftUI dot row renders these left-to-right.
export const PROGRESS_STEP_KEYS: readonly ProgressStepKey[] = [
  "l1",
  "detect",
  "sweep",
  "claim",
  "done",
] as const

export const PROGRESS_STEP_LABELS: Record<ProgressStepKey, string> = {
  l1: "L1 confirmed",
  detect: "Detected",
  sweep: "Swept",
  claim: "Claimed",
  done: "Done",
}

export const CURRENT_LABELS: Record<DepositRecord["phase"], string> = {
  // Hidden from the UI — the WalletHistory and Activity feeds filter
  // awaiting_funds and expired records out — but this map must be
  // exhaustive over DepositPhase, so include placeholders.
  awaiting_funds: "",
  expired: "",
  l1_pending: "Sending to L1",
  detecting: "Waiting for relayer",
  sweeping: "Sweeping",
  claiming: "Claiming",
  stalled: "Reconnecting…",
  done: "",
  failed: "Bridge failed",
}

/**
 * Canonical Reown Coinbase wallet ID. Used to detect when the user picks
 * Coinbase from the wallet picker so we can route through the EIP-681
 * deeplink path instead of WalletConnect (Coinbase doesn't speak WC v2;
 * its MWP requires a Universal Link callback we don't have set up).
 *
 * Must match the `id` of the Coinbase entry in `src/wallet/wallets.ts`.
 */
export const COINBASE_WALLET_ID = "fd20dc426fb37566d803205b19bbc1d4096b248ac04548e3cfb6b3a38bd033aa"

/**
 * Maps a deposit phase onto the index of the *currently active* step in
 * PROGRESS_STEP_KEYS. Steps before this index are "done"; steps after are
 * "pending"; the step at this index is "current" (or "failed"/"stalled").
 *
 *   l1_pending → 0  (L1 in flight)
 *   detecting  → 1  (relayer hasn't picked it up)
 *   sweeping   → 2  (relayer running)
 *   claiming   → 3  (L2 claim in flight)
 *   done       → 5  (all done — beyond the array)
 *   failed     → use the next-expected step (best-effort heuristic)
 */
export function phaseToCurrentIndex(phase: DepositRecord["phase"]): number {
  switch (phase) {
    case "l1_pending":
      return 0
    case "detecting":
      return 1
    case "sweeping":
      return 2
    case "claiming":
      return 3
    case "done":
      return 5
    case "failed":
    case "stalled":
      // Without per-step failure tracking we can't pinpoint where it broke.
      // Default to "detect" as a reasonable midpoint — when we add per-step
      // timestamps we'll replace this with the actual failed step.
      return 1
    default:
      return 0
  }
}

const L1_EXPLORER = l1ExplorerTxBase()
const L2_EXPLORER = l2ExplorerTxEffectsBase()

function explorerUrlForStep(key: ProgressStepKey, record: DepositRecord): string | undefined {
  switch (key) {
    case "l1":
      return record.fundingTxHash ? `${L1_EXPLORER}${record.fundingTxHash}` : undefined
    case "sweep":
      return record.sweepTxHash ? `${L1_EXPLORER}${record.sweepTxHash}` : undefined
    case "claim": {
      if (!record.claimTxHash || record.claimTxHash === "(already-nullified)") return undefined
      return `${L2_EXPLORER}${record.claimTxHash}`
    }
    default:
      return undefined
  }
}

export function recordToProgress(record: DepositRecord): BridgeProgress | undefined {
  const currentIdx = phaseToCurrentIndex(record.phase)
  const isFailed = record.phase === "failed"
  const isStalled = record.phase === "stalled"
  const isDone = record.phase === "done"

  const steps: ProgressStep[] = PROGRESS_STEP_KEYS.map((key, idx) => {
    let state: ProgressStep["state"]
    if (isDone || idx < currentIdx) {
      state = "done"
    } else if (idx === currentIdx) {
      state = isFailed ? "failed" : isStalled ? "stalled" : "current"
    } else {
      state = "pending"
    }
    return { key, label: PROGRESS_STEP_LABELS[key], state, explorerUrl: explorerUrlForStep(key, record) }
  })

  return {
    steps,
    currentLabel: isDone ? "" : (CURRENT_LABELS[record.phase] ?? ""),
    isExpandable: true,
  }
}

// Map a single DepositRecord to the SwiftUI WalletHistoryTransaction shape.
// Called by the grouped path in `walletHistoryProps` in a loop.
export function depositRecordToTransaction(record: DepositRecord): WalletHistoryTransaction {
  const date = new Date(record.startTime)
  return {
    id: record.depositAddress,
    type: "deposit",
    amount: `$${record.amount}`,
    timeLabel: date.toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }),
    dateLabel: date.toLocaleDateString(undefined, {
      day: "2-digit",
      month: "long",
    }),
    status:
      record.phase === "failed" ? "failed" : record.phase === "done" ? "confirmed" : "pending",
    errorMessage: record.error,
    bridgePhase: record.phase === "l1_pending" ? "" : record.phase,
    progress: recordToProgress(record),
  }
}

export function truncateAddress(addr: string): string {
  if (addr.length <= 10) return addr
  return `${addr.slice(0, 4)}...${addr.slice(-4)}`
}

/**
 * Map a WithdrawalRecord to the SwiftUI WalletHistoryTransaction shape so it
 * can render in the chat-style linked-wallet history alongside deposits.
 *
 * - id: `l2TxHash` once mined, else `localId` — also used as the `retryHandle`
 *   fed back to `onRetryFinalizationTap` so `WithdrawalStore.get(handle)`
 *   resolves cleanly in either state.
 * - amount: rendered as `-$<value>` to distinguish outflows in the bubble.
 * - bridgePhase: pass through, with the `awaiting_proven_stalled` synthetic
 *   emitted when the tracker has set `stallStartedAt` (matches the native
 *   view's documented contract — see modules/native-ui/index.ts).
 * - progress: left undefined — withdrawal bubbles don't use the 5-dot step
 *   progress renderer (deposits only).
 */
export function withdrawalRecordToTransaction(
  record: WithdrawalRecord,
): WalletHistoryTransaction {
  const date = new Date(record.startTime)
  const handle = record.l2TxHash ?? record.localId
  const bridgePhase =
    record.phase === "awaiting_proven" && record.stallStartedAt
      ? "awaiting_proven_stalled"
      : record.phase
  return {
    id: handle,
    type: "withdrawal",
    amount: `-$${record.amount}`,
    timeLabel: date.toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }),
    dateLabel: date.toLocaleDateString(undefined, {
      day: "2-digit",
      month: "long",
    }),
    status:
      record.phase === "failed" ? "failed" : record.phase === "done" ? "confirmed" : "pending",
    errorMessage: record.error,
    bridgePhase,
    l1TxHash: record.l1TxHash,
    retryHandle: handle,
  }
}
