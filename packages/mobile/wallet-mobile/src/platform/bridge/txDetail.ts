import type { NativeTxDetailDTO, NativeTxDetailStepDTO } from "../../../modules/native-ui"
import { depositAmounts, isWithdrawalDelayed, sipaDepositEntryId } from "@obsidion/front-core"
import type { SIPADepositRecord, WithdrawalRecord } from "@obsidion/front-core"
import { l1ExplorerTxUrl, l2ExplorerTxUrl } from "../../utils/explorer"

type BridgeDetailSource =
  | { kind: "sipaDeposit"; record: SIPADepositRecord }
  | { kind: "withdrawal"; record: WithdrawalRecord }

/** Sub-label overlaid on a delayed (post-mine, non-terminal) withdrawal rung. */
const WITHDRAWAL_DELAYED_SUBLABEL = "Taking longer than usual..."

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

/** In-flight subline for a SIPA deposit row (the only bridge flow). */
export function bridgePhaseSubline(phase: SIPADepositRecord["phase"]): string {
  switch (phase) {
    case "resolved":
      return "Awaiting funds..."
    case "funding":
      return "Waiting for L1 confirmation..."
    case "funded":
    case "broadcast":
      return "Detecting funds..."
    case "sweeping":
      return "Sweeping into Aztec..."
    case "pendingClaim":
      return "Claiming on Aztec..."
    case "claimed":
      return "Complete"
    case "recovered":
      return "Recovered"
    case "recoverable":
      return "Needs recovery"
    case "failed":
      return "Failed"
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

/**
 * SIPA phases mapped onto the five-step tracking ladder:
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
  const amounts = depositAmounts(record)
  const timeRemaining = "3 minutes remaining..."
  const txHash = record.claimTxHash || record.sweepTxHash || record.recoveryTxHash
  const explorerUrl = record.sweepTxHash
    ? l1ExplorerTxUrl(record.sweepTxHash)
    : record.recoveryTxHash
    ? l1ExplorerTxUrl(record.recoveryTxHash)
    : undefined
  // The Transaction ID row links to the explorer of the layer the DISPLAYED
  // hash lives on — the claim tx is L2 (Aztec Scan), sweep/recovery are L1
  // (Etherscan). Distinct from `explorerUrl`, which feeds the L1-only
  // "View on etherscan" bottom CTA.
  const txIdUrl =
    !isPending && txHash
      ? record.claimTxHash
        ? l2ExplorerTxUrl(record.claimTxHash)
        : l1ExplorerTxUrl(txHash)
      : undefined

  return {
    id: sipaDepositEntryId(record),
    kind: "deposit",
    counterparty: providerLabel(record.walletProvider, record.walletName),
    amountFormatted: formatCurrency(amounts.netDisplay, "+"),
    createdOn: formatDateTime(record.startTime),
    transactionId: terminalOrPendingId(isPending, txHash),
    state: isPending
      ? { kind: "pending", progress: sipaDepositActiveIndex(record.phase) / 5, timeRemaining }
      : { kind: "completed" },
    infoRows: [
      // Gross sent vs the net that credits the L2 balance — reconciles the net
      // header against the on-chain transfer. Omitted for legacy records with
      // no persisted fee.
      ...(amounts.feeKnown
        ? [
            { label: "Deposit amount", value: formatCurrency(amounts.grossDisplay, "") },
            { label: "Deposit fee", value: formatCurrency(amounts.feeDisplay, "-") },
          ]
        : []),
      { label: "Status", value: sipaDepositStatusDetailLabel(record) },
      { label: "Account", value: record.walletName ?? "External Wallet" },
      {
        label: "Address",
        value: truncateMiddle(record.walletAddress || record.sipaAddress, 12),
        opensExplorer: true,
      },
      // The on-chain-proven funding tx (Transfer into the SIPA) — distinct from
      // the sweep/claim hashes above.
      ...(record.fundingTxHash
        ? [
            {
              label: "Funding transaction",
              value: truncateMiddle(record.fundingTxHash, 12),
              url: l1ExplorerTxUrl(record.fundingTxHash),
            },
          ]
        : []),
      { label: "Created on", value: formatDateTime(record.startTime) },
      { label: "Transaction ID", value: terminalOrPendingId(isPending, txHash), url: txIdUrl },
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

function withdrawalExplorerUrl(record: WithdrawalRecord): string | undefined {
  if (record.l1TxHash) return l1ExplorerTxUrl(record.l1TxHash)
  if (record.l2TxHash) return l2ExplorerTxUrl(record.l2TxHash)
  return undefined
}

function buildWithdrawalDetail(record: WithdrawalRecord): NativeTxDetailDTO {
  const isPending = record.phase !== "done" && record.phase !== "failed"
  // A post-mine, non-terminal record that has sat in its phase past the
  // delayed threshold shows a "taking longer than usual" sub-label on its
  // current rung — NOT an error and NOT a distinct phase (`isWithdrawalDelayed`
  // is derived from the record, not a `WithdrawalPhase` value). A mined burn
  // stays finalizable, so this never becomes a failure.
  const delayed = isPending && isWithdrawalDelayed(record)
  const timeRemaining = delayed ? WITHDRAWAL_DELAYED_SUBLABEL : "15 minutes remaining..."
  const explorerUrl = withdrawalExplorerUrl(record)
  const linkedWallet = providerLabel(record.walletProvider, record.recipientAlias)

  // state branches on (phase, cancelReason). A cancel-driven failure
  // ("via-on-chain-race") renders as the dedicated "cancelled" pill; a
  // generic pre-mine failure stays as the existing "completed" state and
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
        // `withdrawalExplorerUrl` prefers l1TxHash over l2TxHash — the same
        // order as the displayed hash, so the link always matches the row.
        url: !isPending && (record.l1TxHash || record.l2TxHash) ? explorerUrl : undefined,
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
  if (source.kind === "withdrawal") return buildWithdrawalDetail(source.record)
  return buildSipaDepositDetail(source.record)
}
