import type { WithdrawalRecord } from "../../core/services/bridge/types"
import {
  WITHDRAWAL_DELAYED_THRESHOLD_MS,
  waitingSince,
} from "../../core/services/bridge/withdrawalPhases"
import type { Failure } from "../errors"
import type { MoveRecord } from "./moveTransition"

/** The wallet asks relayers for a burn's release this long after the burn, then stops. */
export const RELAYER_MAX_PENDING_AGE_MS = 14 * 24 * 60 * 60 * 1000

/**
 * What a delayed move waits on: `releaseLate`, a proven move's release no relayer sent
 * within a withdrawal's wait; `relayerDropped`, a release the wallet no longer asks relayers for.
 */
export type MoveDelay = "releaseLate" | "relayerDropped"

/** Where a move stands. A move that waits on an L1 condition is delayed, never failed. */
export type MoveState =
  | { kind: "proving" }
  | { kind: "submitting" }
  | { kind: "pending" }
  | { kind: "delayed"; reason: MoveDelay }
  | { kind: "done" }
  | { kind: "failed"; failure?: Failure }
  | { kind: "recovered" }
  | { kind: "dropped" }

const PENDING: MoveState = { kind: "pending" }

/**
 * `withdrawal` is the burn's record, once the withdrawals store loaded it. A replayed move has
 * none: its burn was made on another device, and its wait counts from its start time.
 */
export function selectMoveState(
  move: Pick<MoveRecord, "phase" | "failure" | "startTime" | "replayedFrom">,
  withdrawal:
    | Pick<
        WithdrawalRecord,
        | "phase"
        | "l2TxHash"
        | "minedAt"
        | "startTime"
        | "failure"
        | "phaseEnteredAt"
        | "rebuilt"
        | "reorgEpoch"
      >
    | undefined,
  now: number,
): MoveState {
  // A migrated move's funds follow the upgrade, which shows on its own.
  if (move.phase === "claimed" || move.phase === "migrated") return { kind: "done" }
  if (move.phase === "failed") return { kind: "failed", failure: move.failure }
  if (move.phase === "recovered") return { kind: "recovered" }
  if (move.phase === "dropped") return { kind: "dropped" }
  // Released: the deposit's claim follows.
  if (move.phase !== "burning" && move.phase !== "burned") return PENDING
  if (!withdrawal) {
    if (move.phase === "burning") return { kind: "proving" }
    // Not replayed: the burn's record is still loading.
    if (move.replayedFrom === undefined) return PENDING
    return waiting(move.startTime, move.startTime, now)
  }
  if (withdrawal.phase === "failed") return { kind: "failed", failure: withdrawal.failure }
  if (withdrawal.phase === "submitting") {
    return withdrawal.l2TxHash ? { kind: "submitting" } : { kind: "proving" }
  }
  if (withdrawal.phase !== "finalizing_l1") return PENDING
  return waiting(withdrawal.minedAt ?? withdrawal.startTime, waitingSince(withdrawal), now)
}

/**
 * A move whose release waits on L1: since `since` for the end of the wallet's requests, and since
 * `proven` for its late release, which its owner may then send or recover. A replayed move's proof
 * is unread, so its start stands in.
 */
function waiting(since: number, proven: number, now: number): MoveState {
  if (now - since >= RELAYER_MAX_PENDING_AGE_MS)
    return { kind: "delayed", reason: "relayerDropped" }
  if (now - proven >= WITHDRAWAL_DELAYED_THRESHOLD_MS)
    return { kind: "delayed", reason: "releaseLate" }
  return PENDING
}
