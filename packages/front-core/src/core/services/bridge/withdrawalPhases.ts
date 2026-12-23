/** What a withdrawal record's phase means to the screens and the tracker. */

import { CLOCK_SKEW_MARGIN_MS, MAX_TX_LIFETIME_MS } from "@obsidion/core/constants"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import type { Hex } from "viem"
import { escrowLeg } from "./escrowLeg"
import type { WithdrawalPhase, WithdrawalRecord } from "./types"

/**
 * When a post-mine record has sat in its current phase longer than this, the UI
 * flips to the non-terminal `delayed` presentation ("taking longer than usual").
 * Sized well above the deployment's ~40-min proven cadence so a normal wait is
 * never mislabeled; tuned against measured latency in the staging smoke.
 */
export const WITHDRAWAL_DELAYED_THRESHOLD_MS = 60 * 60 * 1000

/**
 * How long a funded escrow may wait for a relayer before the user is offered to run the swap
 * themselves. The relayer drops an operation after its retry budget (ten simulations at 30 s
 * apart), so past this a swap nobody has run is one nobody will.
 */
export const SWAP_STUCK_THRESHOLD_MS = 5 * 60 * 1000

/** Post-mine phases that keep advancing toward `done` (i.e. can be `delayed`). */
const POST_MINE_NONTERMINAL_PHASES: ReadonlySet<WithdrawalPhase> = new Set<WithdrawalPhase>([
  "l2_mined",
  "awaiting_proven",
  "finalizing_l1",
  "swapping",
])

export function isTerminalPhase(phase: WithdrawalPhase): boolean {
  return phase === "done" || phase === "recovered" || phase === "failed"
}

export function isPostMineNonTerminal(phase: WithdrawalPhase): boolean {
  return POST_MINE_NONTERMINAL_PHASES.has(phase)
}

/** Proven-or-later: a receipt can skip past `proven` straight to `finalized`. */
export function isAtLeastProven(status: TxStatus): boolean {
  return status === TxStatus.PROVEN || status === TxStatus.FINALIZED
}

/**
 * Whether a sent burn whose receipt failed it may still land, so it stays in flight. A node says
 * dropped of any tx it does not hold, even one another node includes later, while a reverted
 * inclusion is final. Only a move's burn waits on a dropped answer: its deposit lands for this
 * device to claim, and a burn it took for failed would strand it. It waits until its expiry passes,
 * or the sdk's cap on any tx's life where an older build saved none. Any other burn ends on it.
 */
export function droppedMayLand(
  record: Pick<WithdrawalRecord, "skyMove" | "vaultMove" | "expiresAtMs" | "startTime">,
  receipt: { status: TxStatus },
  now: number,
): boolean {
  if (receipt.status !== TxStatus.DROPPED || (!record.skyMove && !record.vaultMove)) return false
  const expiresAtMs = record.expiresAtMs ?? record.startTime + MAX_TX_LIFETIME_MS
  return now <= expiresAtMs + CLOCK_SKEW_MARGIN_MS
}

/**
 * When the record's current wait began: when it entered its phase. A record rebuilt from chain was
 * never watched on this device, so its wait counts from the burn's block time instead, unless a
 * reorg has restarted it since.
 */
export function waitingSince(
  record: Pick<WithdrawalRecord, "phaseEnteredAt" | "startTime" | "rebuilt" | "reorgEpoch">,
): number {
  if (record.rebuilt && !record.reorgEpoch) return record.startTime
  return record.phaseEnteredAt ?? record.startTime
}

/**
 * DERIVED, non-terminal `delayed` presentation. True when a post-mine record has
 * waited in its current phase past the threshold (see `waitingSince`). Not a stored
 * phase — the record's `phase` stays `l2_mined`/`awaiting_proven`/`finalizing_l1`;
 * presenters overlay "taking longer than usual" without firing a failure. Pre-mine
 * and terminal records are never delayed.
 */
export function isWithdrawalDelayed(
  record: WithdrawalRecord,
  now: number,
  thresholdMs: number = WITHDRAWAL_DELAYED_THRESHOLD_MS,
): boolean {
  if (!isPostMineNonTerminal(record.phase)) return false
  return now - waitingSince(record) >= thresholdMs
}

/**
 * Whether the burn is a link escrow's rather than the account's. Its recovery events are the
 * escrow's, which this wallet can't read. A golden-ticket registration burn is the account's own.
 */
export function isEscrowBurn(record: Pick<WithdrawalRecord, "source" | "intent">): boolean {
  return record.source === "paylink" && record.intent !== "registration"
}

/** Whether this wallet can build the burn's release: a link's burn only from its stored request. */
export function canBuildRelease(
  record: Pick<WithdrawalRecord, "source" | "intent" | "finalizationRequest">,
): boolean {
  return !isEscrowBurn(record) || record.finalizationRequest !== undefined
}

/**
 * Whether `record` may be finalized by the user themselves. The portal's `withdraw` is
 * permissionless whatever the prover tip, so the user can release a proven burn — but only once the
 * L2 side is done (`finalizing_l1`) and only once the wait has been delayed for a while, since a
 * relayer that lands first will make the call revert. A swapped payout is recovered instead, and a
 * route on the `MultiStepExecutor` takes the exits `canExitExecutorWithdrawal` offers.
 */
export function canSelfFinalizeWithdrawal(record: WithdrawalRecord, now: number): boolean {
  return (
    !record.stablecoinPayout &&
    !executorRecoveryNonce(record) &&
    canBuildRelease(record) &&
    record.phase === "finalizing_l1" &&
    isWithdrawalDelayed(record, now) &&
    // `l2TxHash` exists means the burn is done on the L2 side.
    !!record.l2TxHash &&
    // `finalizeTxHash` exists means one is already in flight.
    !record.finalizeTxHash
  )
}

/**
 * Whether the user may run a swap or bridge-out record's escrow themselves. `deployAndExecute` is
 * permissionless and pays its caller the tip, so once the escrow has waited past
 * `SWAP_STUCK_THRESHOLD_MS` with no relayer the user is the relayer. A record that cannot rebuild
 * its escrow leg has nothing to run.
 */
export function canSelfExecuteSwap(
  record: WithdrawalRecord,
  now: number,
  thresholdMs: number = SWAP_STUCK_THRESHOLD_MS,
): boolean {
  return (
    record.phase === "swapping" &&
    escrowLeg(record) !== undefined &&
    // `swapExecuteTxHash` exists means a self-run is already in flight.
    !record.swapExecuteTxHash &&
    isWithdrawalDelayed(record, now, thresholdMs)
  )
}

/** Whether the escrow's DAI can be signed back out: parked `recoverable`, with a rebuildable leg. */
export function canRecoverSwap(record: WithdrawalRecord): boolean {
  return record.phase === "recoverable" && escrowLeg(record) !== undefined
}

/**
 * Whether a payout on the stablecoin withdrawal executor can be recovered as DAI: proven, unreleased
 * past the delay, with the nonce its recovery salt derives from. `recover` releases the withdrawal
 * itself, so a relayer that lands first makes it revert.
 */
export function canRecoverStablecoinPayout(record: WithdrawalRecord, now: number): boolean {
  return (
    record.stablecoinPayout !== undefined &&
    !record.stablecoinPayout.executor &&
    canBuildRelease(record) &&
    record.phase === "finalizing_l1" &&
    !!record.l2TxHash &&
    !record.recoveryTxHash &&
    isWithdrawalDelayed(record, now)
  )
}

/**
 * The nonce the recovery salt of a bridge-out, a withdrawal as ETH or a swapped payout on the
 * `MultiStepExecutor` derives from. Undefined for any other withdrawal, an investing asset's among
 * them, whose exits take back DAI.
 */
export function executorRecoveryNonce(
  record: Pick<
    WithdrawalRecord,
    "bridgeOut" | "executorSwap" | "executorUnwrap" | "stablecoinPayout"
  >,
): Hex | undefined {
  if (record.executorUnwrap) return undefined
  const legs = [record.bridgeOut, record.executorSwap, record.stablecoinPayout]
  return legs.find((leg) => leg?.executor)?.nonce
}

/**
 * Whether a withdrawal on the `MultiStepExecutor` offers its exits: proven, unreleased past the
 * delay. The user may send the release themselves, which runs the route, or recover the DAI, which
 * a route that cannot run leaves as the only way out. A relayer that lands first reverts either.
 */
export function canExitExecutorWithdrawal(record: WithdrawalRecord, now: number): boolean {
  return (
    executorRecoveryNonce(record) !== undefined &&
    canBuildRelease(record) &&
    record.phase === "finalizing_l1" &&
    !!record.l2TxHash &&
    // `finalizeTxHash` exists means the user's own release is in flight.
    !record.finalizeTxHash &&
    !record.recoveryTxHash &&
    isWithdrawalDelayed(record, now)
  )
}
