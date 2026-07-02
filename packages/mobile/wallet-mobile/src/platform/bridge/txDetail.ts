import type { NativeTxDetailDTO, NativeTxDetailStepDTO } from "../../../modules/native-ui"
import type { DepositRecord, SIPADepositRecord, WithdrawalRecord } from "@obsidion/front-core"
import { l1ExplorerTxUrl, l2ExplorerTxEffectsBase } from "../../utils/explorer"

type BridgeDetailSource =
  | { kind: "deposit"; record: DepositRecord }
  | { kind: "sipaDeposit"; record: SIPADepositRecord }
  | { kind: "withdrawal"; record: WithdrawalRecord }

const L2_EXPLORER = l2ExplorerTxEffectsBase()

function formatCurrency(amount: string, sign: "+" | "-" | ""): string {
  const parsed = Number(amount)
  const value = Number.isFinite(parsed) ? Math.abs(parsed).toFixed(2) : amount
  return `${sign}$${value}`
}

function formatDateTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
}

function truncateMiddle(value: string, length = 12): string {
  if (value.length <= length) return value
  const keep = Math.max(4, Math.floor((length - 1) / 2))
  return `${value.slice(0, keep)}...${value.slice(-keep)}`
}

function providerLabel(provider?: string, fallback?: string): string {
  if (fallback && fallback.trim()) return fallback
  if (!provider || provider === "unknown") return "External Wallet"
  return provider
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ")
}

export function bridgePhaseSubline(
  phase: DepositRecord["phase"] | WithdrawalRecord["phase"],
): string {
  switch (phase) {
    case "l1_pending":
      return "Waiting for L1 confirmation..."
    case "detecting":
      return "Detecting funds..."
    case "sweeping":
      return "Sweeping into Aztec..."
    case "claiming":
      return "Claiming on Aztec..."
    case "stalled":
      return "Bridge stalled, retrying..."
    case "submitting":
      return "Submitting to Aztec..."
    case "l2_mined":
    case "awaiting_proven":
      return "Awaiting proof..."
    case "finalizing_l1":
      return "Finalizing on L1..."
    case "done":
      return "Complete"
    case "failed":
      return "Failed"
    case "awaiting_funds":
      return "Awaiting funds..."
    case "expired":
      return "Expired"
    default:
      return "Bridge in progress..."
  }
}

function terminalOrPendingId(isPending: boolean, id?: string): string {
  if (isPending) return "Pending"
  return id ? truncateMiddle(id, 12) : "Pending"
}

function stepStatus(
  index: number,
  activeIndex: number,
  isDone: boolean,
): NativeTxDetailStepDTO["status"] {
  if (isDone || index < activeIndex) return "done"
  if (index === activeIndex) return "active"
  return "upcoming"
}

function stepTrailing(
  index: number,
  status: NativeTxDetailStepDTO["status"],
  timeRemaining: string,
  completedAt?: number,
): string | undefined {
  if (status === "active") return undefined
  if (status === "upcoming" && index === 3) return timeRemaining
  if (status === "done" && completedAt) {
    return new Date(completedAt).toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    })
  }
  return undefined
}

function depositActiveIndex(phase: DepositRecord["phase"]): number {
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
      return 1
    case "awaiting_funds":
    case "expired":
      return 0
    default:
      return 0
  }
}

function withdrawalActiveIndex(phase: WithdrawalRecord["phase"]): number {
  switch (phase) {
    case "submitting":
      return 0
    case "l2_mined":
      return 1
    case "awaiting_proven":
      return 2
    case "finalizing_l1":
      return 3
    case "done":
      return 5
    case "failed":
      return 2
    default:
      return 0
  }
}

function buildSteps(
  labels: string[],
  activeIndex: number,
  isDone: boolean,
  timeRemaining: string,
  completedAt?: number,
): NativeTxDetailStepDTO[] {
  return labels.map((label, index) => {
    const status = stepStatus(index, activeIndex, isDone)
    return {
      label,
      status,
      trailing: stepTrailing(index, status, timeRemaining, completedAt),
    }
  })
}

function depositExplorerUrl(record: DepositRecord): string | undefined {
  const hash = record.fundingTxHash || record.l1TxHash || record.sweepTxHash
  return hash ? l1ExplorerTxUrl(hash) : undefined
}

function withdrawalExplorerUrl(record: WithdrawalRecord): string | undefined {
  if (record.l1TxHash) return l1ExplorerTxUrl(record.l1TxHash)
  if (record.l2TxHash) return `${L2_EXPLORER}${record.l2TxHash}`
  return undefined
}

function depositStatusDetailLabel(record: DepositRecord): string {
  switch (record.phase) {
    case "awaiting_funds":
      return "Awaiting funds"
    case "l1_pending":
      return "L1 pending"
    case "detecting":
      return "Waiting for relayer"
    case "sweeping":
      return "Sweeping"
    case "claiming":
      return "Claiming"
    case "stalled":
      return "Bridge stalled"
    case "expired":
      return "Expired"
    case "done":
      return "Completed"
    case "failed":
      return record.error ?? "Failed"
    default:
      return "Bridge in progress"
  }
}

function buildDepositDetail(record: DepositRecord): NativeTxDetailDTO {
  const isPending = record.phase !== "done" && record.phase !== "failed"
  const timeRemaining = "3 minutes remaining..."
  const explorerUrl = depositExplorerUrl(record)

  return {
    id: record.depositAddress,
    kind: "deposit",
    counterparty: providerLabel(record.walletProvider, record.walletName),
    amountFormatted: formatCurrency(record.amount, "+"),
    createdOn: formatDateTime(record.startTime),
    transactionId: terminalOrPendingId(
      isPending,
      record.claimTxHash || record.sweepTxHash || record.l1TxHash,
    ),
    state: isPending
      ? { kind: "pending", progress: depositActiveIndex(record.phase) / 5, timeRemaining }
      : { kind: "completed" },
    infoRows: [
      { label: "Status", value: depositStatusDetailLabel(record) },
      {
        label: "Provider",
        value: providerLabel(record.walletProvider, record.walletName),
        opensExplorer: true,
      },
      { label: "Account", value: record.walletName ?? "External Wallet" },
      {
        label: "Address",
        value: truncateMiddle(record.walletAddress || record.depositAddress, 12),
        opensExplorer: true,
      },
      { label: "Created on", value: formatDateTime(record.startTime) },
      {
        label: "Transaction ID",
        value: terminalOrPendingId(
          isPending,
          record.claimTxHash || record.sweepTxHash || record.l1TxHash,
        ),
      },
    ],
    steps: buildSteps(
      ["L1 confirmed", "Detected", "Swept", "Received", "Completed"],
      depositActiveIndex(record.phase),
      record.phase === "done",
      timeRemaining,
      record.endTime,
    ),
    bottomAction: explorerUrl ? "viewOnEtherscan" : "none",
    explorerUrl,
  }
}

/**
 * SIPA phases mapped onto the legacy deposit step ladder so the tracking
 * sheet renders identically for both stacks:
 * resolved/funding → 0 (address minted / L1 transfer in flight), funded → 1,
 * broadcast/sweeping → 2, pendingClaim → 3 (swept, settling),
 * claimed/recovered → done. failed/recoverable park at their last stage.
 */
function sipaDepositActiveIndex(phase: SIPADepositRecord["phase"]): number {
  switch (phase) {
    case "resolved":
    case "funding":
      return 0
    case "funded":
      return 1
    case "broadcast":
    case "sweeping":
      return 2
    case "pendingClaim":
      return 3
    case "claimed":
    case "recovered":
      return 5
    case "recoverable":
      return 1
    case "failed":
      return 1
    default:
      return 0
  }
}

function sipaDepositStatusDetailLabel(record: SIPADepositRecord): string {
  switch (record.phase) {
    case "resolved":
      return "Awaiting funds"
    case "funding":
      return "L1 pending"
    case "funded":
    case "broadcast":
      return "Waiting for relayer"
    case "sweeping":
      return "Sweeping"
    case "pendingClaim":
      return "Claiming"
    case "claimed":
      return "Completed"
    case "recovered":
      return "Recovered"
    case "recoverable":
      return "Needs recovery"
    case "failed":
      return record.error ?? "Failed"
    default:
      return "Bridge in progress"
  }
}

function buildSipaDepositDetail(record: SIPADepositRecord): NativeTxDetailDTO {
  const isPending =
    record.phase !== "claimed" && record.phase !== "failed" && record.phase !== "recovered"
  const timeRemaining = "3 minutes remaining..."
  const txHash = record.claimTxHash || record.sweepTxHash || record.recoveryTxHash
  const explorerUrl = record.sweepTxHash
    ? l1ExplorerTxUrl(record.sweepTxHash)
    : record.recoveryTxHash
    ? l1ExplorerTxUrl(record.recoveryTxHash)
    : undefined

  return {
    id: record.sipaAddress,
    kind: "deposit",
    counterparty: providerLabel(record.walletProvider, record.walletName),
    amountFormatted: formatCurrency(record.amount, "+"),
    createdOn: formatDateTime(record.startTime),
    transactionId: terminalOrPendingId(isPending, txHash),
    state: isPending
      ? { kind: "pending", progress: sipaDepositActiveIndex(record.phase) / 5, timeRemaining }
      : { kind: "completed" },
    infoRows: [
      { label: "Status", value: sipaDepositStatusDetailLabel(record) },
      {
        label: "Provider",
        value: providerLabel(record.walletProvider, record.walletName),
        opensExplorer: true,
      },
      { label: "Account", value: record.walletName ?? "External Wallet" },
      {
        label: "Address",
        value: truncateMiddle(record.walletAddress || record.sipaAddress, 12),
        opensExplorer: true,
      },
      { label: "Created on", value: formatDateTime(record.startTime) },
      { label: "Transaction ID", value: terminalOrPendingId(isPending, txHash) },
    ],
    steps: buildSteps(
      ["L1 confirmed", "Detected", "Swept", "Received", "Completed"],
      sipaDepositActiveIndex(record.phase),
      record.phase === "claimed" || record.phase === "recovered",
      timeRemaining,
      record.endTime,
    ),
    bottomAction: explorerUrl ? "viewOnEtherscan" : "none",
    explorerUrl,
  }
}

function buildWithdrawalDetail(record: WithdrawalRecord): NativeTxDetailDTO {
  const isPending = record.phase !== "done" && record.phase !== "failed"
  const timeRemaining = "15 minutes remaining..."
  const explorerUrl = withdrawalExplorerUrl(record)
  const linkedWallet = providerLabel(record.walletProvider, record.recipientAlias)

  // state branches on (phase, cancelReason). A cancel-driven failure
  // ("via-on-chain-race") renders as the dedicated "cancelled" pill; a
  // generic L1-redeem failure stays as the existing "completed" state and
  // surfaces the Retry affordance at the row level. Pre-submit cancel
  // ("before-signing") also routes here once the cancel router patches
  // phase=failed + cancelReason on the WithdrawalStorage record.
  const isCancelled = record.phase === "failed" && record.cancelReason !== undefined
  const state: NativeTxDetailDTO["state"] = isPending
    ? { kind: "pending", progress: withdrawalActiveIndex(record.phase) / 5, timeRemaining }
    : isCancelled
    ? { kind: "cancelled" }
    : { kind: "completed" }

  // the detail-sheet Cancel button is
  // post-submit-only after the hook collapse — pre-submit Cancel is
  // owned by the in-flow modal now. For the withdraw row, that means the
  // visibility flag must require an `l2TxHash` (proof the L2 burn hit
  // mempool); without it, `useActivityRowRemediation.requestCancel` would
  // bail with "tx not yet on-chain" and the visible button would be
  // misleading. Bridge rows also need to be in the cancel-eligible
  // pre-finalize window (phase ∈ {submitting, l2_mined}); past
  // `awaiting_proven`/`finalizing_l1`/`done`/`failed`, the L1 outbox is
  // settling and a race-tx is meaningless.
  const inCancelWindow = record.phase === "submitting" || record.phase === "l2_mined"
  const canShowCancel = inCancelWindow && Boolean(record.l2TxHash)
  const highLevelStatus: NativeTxDetailDTO["highLevelStatus"] = isPending
    ? "pending"
    : record.phase === "done"
    ? "successful"
    : isCancelled
    ? "cancelled"
    : "failed"

  return {
    id: record.l2TxHash ?? record.localId,
    kind: "withdrawal",
    // Withdraw rows carry flowKind=withdraw for SwiftUI kind-aware copy.
    flowKind: "withdraw",
    counterparty: linkedWallet,
    amountFormatted: formatCurrency(record.amount, ""),
    createdOn: formatDateTime(record.startTime),
    transactionId: terminalOrPendingId(isPending, record.l1TxHash || record.l2TxHash),
    state,
    infoRows: [
      { label: "Linked Wallet", value: linkedWallet, opensExplorer: true },
      { label: "Address", value: truncateMiddle(record.recipient, 12), opensExplorer: true },
      { label: "Created on", value: formatDateTime(record.startTime) },
      {
        label: "Transaction ID",
        value: terminalOrPendingId(isPending, record.l1TxHash || record.l2TxHash),
      },
    ],
    steps: buildSteps(
      ["L2 submitted", "L2 confirmed", "Proven", "L1 finalized", "Completed"],
      withdrawalActiveIndex(record.phase),
      record.phase === "done",
      timeRemaining,
      record.endTime,
    ),
    bottomAction: explorerUrl ? "viewOnEtherscan" : "none",
    explorerUrl,
    // synth-row identifying fields so the cancel router can locate the
    // WithdrawalRecord by `queueId === localId`. `operationId` is used by
    // `useActivityRowRemediation` and the cross-store cancel router.
    canShowCancel,
    queueId: record.localId,
    operationId: record.operationId,
    highLevelStatus,
  }
}

export function buildBridgeTxDetailDTO(source: BridgeDetailSource): NativeTxDetailDTO {
  if (source.kind === "deposit") return buildDepositDetail(source.record)
  if (source.kind === "sipaDeposit") return buildSipaDepositDetail(source.record)
  return buildWithdrawalDetail(source.record)
}
