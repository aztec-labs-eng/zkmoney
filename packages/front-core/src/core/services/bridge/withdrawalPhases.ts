/** What a withdrawal record's phase means to the screens and the tracker. */

import { CLOCK_SKEW_MARGIN_MS, MAX_TX_LIFETIME_MS } from "@obsidion/core/constants"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import type { Hex } from "viem"
import { escrowLeg } from "./escrowLeg"
import type { WithdrawalPhase, WithdrawalRecord } from "./types"
import {
  withdrawalMessages,
  type WithdrawalMessage,
  type WithdrawalMessageFields,
} from "../../../engine/withdrawals/withdrawalMessage"
import type { BurnSeen } from "../../../engine/withdrawals/withdrawalMessageEvents"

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
 * Whether a sent burn waits on a node that answers dropped: the user's own withdrawal and a move's
 * burn do. A link's burn ends on that answer, so the link can be tried again, and so does a
 * backup's funding, which its rotation follows by its hash.
 */
export function waitsOnDropped(record: Pick<WithdrawalRecord, "source" | "intent">): boolean {
  return record.source !== "paylink" && !record.intent
}

/**
 * Whether a sent burn whose receipt failed it may still land, so it stays in flight. A node says
 * dropped of any tx it does not hold, even one another node includes later, while a reverted
 * inclusion is final. A burn that waits on that answer ({@link waitsOnDropped}) does so until its
 * expiry passes, or the sdk's cap on any tx's life where no expiry was saved.
 */
export function droppedMayLand(
  record: Pick<WithdrawalRecord, "source" | "intent" | "expiresAtMs" | "startTime">,
  receipt: { status: TxStatus },
  now: number,
): boolean {
  if (receipt.status !== TxStatus.DROPPED || !waitsOnDropped(record)) return false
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

/** A link's burn is released only from the request its message kept. */
const releasable = (
  record: Pick<WithdrawalRecord, "source" | "intent">,
  message: WithdrawalMessage,
): boolean => !isEscrowBurn(record) || message.finalizationRequest !== undefined

/** Whether this wallet can build any release of the burn: a link's only from a stored request. */
export function canBuildRelease(
  record: Pick<WithdrawalRecord, "source" | "intent"> & WithdrawalMessageFields,
): boolean {
  return withdrawalMessages(record).some((message) => releasable(record, message))
}

/**
 * The one message a self-finalize releases, as its record held it when the exit opened: what the
 * call the user signs must release, and the burn that what they sent is saved against.
 */
export interface ReleaseTarget extends BurnSeen {
  readonly localId: string
  readonly l2TxHash: Hex | undefined
  /** Undefined only for a burn's one message that nothing has named yet. */
  readonly withdrawalId: Hex | undefined
  readonly finalizationRequest: Hex | undefined
  /**
   * Base units it takes from the balance, its fee and tips included. Undefined only for a burn's one
   * message whose record kept no raw figure.
   */
  readonly amount: bigint | undefined
  /** The release the user last sent for it, if any. */
  readonly prior: Hex | undefined
}

/** What became of a message's last manual release, in the order its message is picked. */
const RELEASE_ORDER = [undefined, "failed", "pending"] as const

/**
 * The message a self-finalize releases next: the first of the burn's that L1 has not released and
 * the user sent nothing for. Undefined when none is left to release.
 *
 * A release that did not succeed can be sent again, once every other message was sent for. One that
 * reverted comes first. One still `pending` may yet land, but nothing says it will: the wallet can
 * have replaced or dropped it, and a closed tab or a timeout leaves its receipt unread. L1 releases
 * a message once, so a second release costs gas and moves nothing. One that succeeded is not sent
 * again: the tracker reads it on L1.
 */
export function releaseTarget(record: WithdrawalRecord): ReleaseTarget | undefined {
  const { localId, l2TxHash, reorgEpoch } = record
  const messages = withdrawalMessages(record)
  // Only an ID and an amount of its own tell one message of several from the others.
  const several = messages.length > 1
  const open = messages.filter(
    (m) => !m.released && releasable(record, m) && (!several || (m.withdrawalId && m.amount)),
  )
  const next = RELEASE_ORDER.flatMap((sent) => open.filter((m) => m.manualRelease?.state === sent))
  if (!next.length) return undefined
  const { withdrawalId, finalizationRequest, manualRelease } = next[0]
  const amount = next[0].amount ?? (several ? undefined : record.rawAmount)
  return {
    localId,
    l2TxHash,
    reorgEpoch,
    withdrawalId,
    finalizationRequest,
    amount: amount === undefined ? undefined : BigInt(amount),
    prior: manualRelease?.hash,
  }
}

/**
 * Whether the user may finalize a message of `record` themselves. The portal's `withdraw` is
 * permissionless whatever the prover tip, so the user can release a proven burn — but only once the
 * L2 side is done (`finalizing_l1`) and only once the wait has been delayed for a while, since a
 * relayer that lands first will make the call revert. A swapped payout is recovered instead.
 */
export function canSelfFinalizeWithdrawal(record: WithdrawalRecord, now: number): boolean {
  return (
    !record.stablecoinPayout &&
    record.phase === "finalizing_l1" &&
    isWithdrawalDelayed(record, now) &&
    // `l2TxHash` exists means the burn is done on the L2 side.
    !!record.l2TxHash &&
    releaseTarget(record) !== undefined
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
 * Whether a swapped payout can be recovered as DAI: proven, unreleased past the delay, with the nonce its recovery
 * salt derives from. `recover` releases the withdrawal itself, so a relayer that lands first makes it revert. It is
 * built for a burn's one message.
 */
export function canRecoverStablecoinPayout(record: WithdrawalRecord, now: number): boolean {
  return (
    record.stablecoinPayout !== undefined &&
    withdrawalMessages(record).length === 1 &&
    canBuildRelease(record) &&
    record.phase === "finalizing_l1" &&
    !!record.l2TxHash &&
    !record.recoveryTxHash &&
    isWithdrawalDelayed(record, now)
  )
}
