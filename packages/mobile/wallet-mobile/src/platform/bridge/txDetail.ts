import type { NativeTxDetailDTO, NativeTxDetailStepDTO } from "../../../modules/native-ui"
import type { SIPADepositRecord } from "@obsidion/front-core"
import { l1ExplorerTxUrl } from "../../utils/explorer"

type BridgeDetailSource = { kind: "sipaDeposit"; record: SIPADepositRecord }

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

export function buildBridgeTxDetailDTO(source: BridgeDetailSource): NativeTxDetailDTO {
  return buildSipaDepositDetail(source.record)
}
