import type {
  DepositExit,
  DepositStuckState,
  NoteStatus,
  PaylinkStatus,
  WithdrawalState,
} from "./assets"
import type { Environment } from "./environment"

export function formatAmount(amount: string, symbol: string): string {
  return `${amount} ${symbol}`
}

export function shortAddress(addr: string): string {
  return addr.length <= 12 ? addr : `${addr.slice(0, 6)}…${addr.slice(-4)}`
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  })
}

/** "v5" alone, or "v5 · before 12 Jan 2026" when the rollup version has portal splits. */
export function envDisplayName(env: Environment): string {
  return env.portalLabel ? `${env.rollupVersion} · ${env.portalLabel}` : env.rollupVersion
}

export const STUCK_STATE_LABELS: Record<DepositStuckState, string> = {
  "sipa-approved": "Sent to your deposit address, never swept in",
  "escrow-message-pending": "Escrowed on L1, not yet processed on L2",
  "absorbed-unclaimed": "Arrived on L2, never claimed into your wallet",
  "frozen-in-escrow": "Was in escrow when the portal froze",
  "wrong-chain": "On a chain without a registry deployment",
}

export const WITHDRAWAL_STATE_LABELS: Record<WithdrawalState, string> = {
  "ready-to-submit": "Ready to finalize on L1",
  "submitted-pending": "Submitted, awaiting confirmation",
  "void-post-freeze": "Void: burned after the freeze",
}

export const NOTE_STATUS_LABELS: Record<NoteStatus, string> = {
  spendable: "Spendable",
  frozen: "Frozen",
  refunded: "Refunded",
}

export const PAYLINK_STATUS_LABELS: Record<PaylinkStatus, string> = {
  unclaimed: "Not yet claimed",
  claimed: "Claimed",
  expired: "Expired",
}

export function exitLabel(exit: DepositExit): string {
  switch (exit.method) {
    case "sipa-recover":
      return "Recover back to L1"
    case "sweep":
      return "Sweep forward to L2"
    case "claim":
      return "Claim on L2"
    case "top-up-and-sweep":
      return "Top up and sweep"
    case "refund-bundle":
      return "Refund with proof + TEE co-signature"
  }
}
