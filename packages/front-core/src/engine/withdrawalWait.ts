/**
 * Why an in-flight withdrawal is still waiting. Each post-mine phase waits on a different thing:
 * the Aztec tx, Ethereum accepting the withdrawal, a relayer's release, or the user's own release
 * tx. Only the first of those leaves the balance untouched. `finalizing_l1` splits on
 * `finalizeTxHash`, and `swapping` on `swapExecuteTxHash`: a transaction already in flight waits
 * on itself, not on a relayer.
 */
import type { SwapEscrowOutput } from "@obsidion/sdk"
import {
  canSelfExecuteSwap,
  canSelfFinalizeWithdrawal,
  isWithdrawalDelayed,
} from "../core/services/bridge/withdrawalPhases"
import { WITHDRAWAL_TERMINAL_PHASES, type WithdrawalRecord } from "../core/services/bridge/types"
import type { WithdrawalReleaseEta } from "../core/services/bridge/withdrawalReleaseEta"

/** A wait that promises the release: what the released funds are swapped to before they arrive. */
interface SwapLeg {
  swappedTo?: SwapEscrowOutput
}

/** What an in-flight withdrawal waits on. */
export type WithdrawalWait =
  /** The device proves the burn; the amount is still in the balance. */
  | { kind: "proving" }
  /** The burn is sent and not mined yet; the amount is still in the balance. */
  | { kind: "submitting" }
  /** Deducted, and being released to `chainName`: a bridge-out's destination, else Ethereum. */
  | ({ kind: "releasing"; chainName?: string } & SwapLeg)
  /** Ethereum accepted it and a relayer has yet to release it; `selfFinalize` once the user may. */
  | ({ kind: "awaiting-relayer"; selfFinalize: boolean } & SwapLeg)
  /** The user's own release is in flight. */
  | ({ kind: "awaiting-own-finalization" } & SwapLeg)
  /** Released to the swap escrow, waiting on a relayer's swap; `selfExecute` once the user may. */
  | { kind: "awaiting-swap"; selfExecute: boolean }
  /** The user's own swap is in flight. */
  | { kind: "awaiting-own-swap" }
  /** The swap ran and a bridge delivers the funds on the other chain. */
  | { kind: "bridging" }
  /** The swap cannot run; the funds can be recovered. */
  | { kind: "recoverable" }
  | { kind: "failed" }

/** Undefined once the withdrawal is released or recovered: there is no wait left to explain. */
export function withdrawalWait(record: WithdrawalRecord, now: number): WithdrawalWait | undefined {
  const swappedTo = record.swapOutput
  switch (record.phase) {
    case "submitting":
      return { kind: record.l2TxHash ? "submitting" : "proving" }
    case "l2_mined":
    case "awaiting_proven":
      return { kind: "releasing", chainName: record.bridgeOut?.chainName, swappedTo }
    case "finalizing_l1":
      if (record.finalizeTxHash) return { kind: "awaiting-own-finalization", swappedTo }
      return {
        kind: "awaiting-relayer",
        selfFinalize: canSelfFinalizeWithdrawal(record, now),
        swappedTo,
      }
    case "swapping":
      if (record.swapExecuteTxHash) return { kind: "awaiting-own-swap" }
      return { kind: "awaiting-swap", selfExecute: canSelfExecuteSwap(record, now) }
    case "bridging":
      return { kind: "bridging" }
    case "recoverable":
      return { kind: "recoverable" }
    case "failed":
      return { kind: "failed" }
    case "done":
    case "recovered":
      return undefined
  }
}

/** What a cash-out visitor waits on once the burn is sent. */
export type ReleaseWait =
  | { kind: "recoverable" }
  /** Late, and no relayer has released it: the user may send the release. */
  | ({ kind: "release-it-yourself" } & SwapLeg)
  /** Late, and no relayer has run the swap: the user may run it. */
  | { kind: "swap-it-yourself" }
  | { kind: "delayed" }
  /** Ethereum releases the funds on its own, after `eta` where the page has it. */
  | ({ kind: "releases-on-its-own"; eta?: WithdrawalReleaseEta } & SwapLeg)

/**
 * A cash-out visitor's wait once the burn is sent, until it ends. The page has no activity list, so
 * this wait is where a late release names the exit the page offers.
 */
export function releaseWait(
  record: WithdrawalRecord,
  now: number,
  /** The release's timing where the page has it. */
  eta?: WithdrawalReleaseEta,
): ReleaseWait | undefined {
  if (record.phase === "recoverable") return { kind: "recoverable" }
  if (!record.l2TxHash || WITHDRAWAL_TERMINAL_PHASES.has(record.phase)) return
  const swappedTo = record.swapOutput
  if (canSelfFinalizeWithdrawal(record, now)) return { kind: "release-it-yourself", swappedTo }
  if (canSelfExecuteSwap(record, now)) return { kind: "swap-it-yourself" }
  if (isWithdrawalDelayed(record, now)) return { kind: "delayed" }
  return { kind: "releases-on-its-own", eta, swappedTo }
}
