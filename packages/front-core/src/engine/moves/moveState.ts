import type { WithdrawalRecord } from "../../core/services/bridge/types"
import {
  WITHDRAWAL_DELAYED_THRESHOLD_MS,
  waitingSince,
} from "../../core/services/bridge/withdrawalPhases"
import type { Failure } from "../errors"
import type { MoveRecord } from "./moveTransition"

export const RELAYER_MAX_PENDING_AGE_MS = 14 * 24 * 60 * 60 * 1000

export type MoveDelay = "releaseLate" | "relayerDropped"

export type MoveState =
  | { kind: "proving" }
  | { kind: "submitting" }
  | { kind: "pending" }
  | { kind: "delayed"; reason: MoveDelay; dropped: boolean }
  | { kind: "done" }
  | { kind: "failed"; failure?: Failure }
  | { kind: "recovered" }
  | { kind: "dropped" }

const PENDING: MoveState = { kind: "pending" }

export function selectMoveState(
  move: Pick<MoveRecord, "phase" | "rail" | "failure" | "startTime" | "replayedFrom">,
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
  if (move.phase === "claimed" || move.phase === "migrated") return { kind: "done" }
  if (move.phase === "failed") return { kind: "failed", failure: move.failure }
  if (move.phase === "recovered") return { kind: "recovered" }
  if (move.phase === "dropped") return { kind: "dropped" }
  if (move.phase !== "burning" && move.phase !== "burned") return PENDING
  if (!withdrawal) {
    if (move.phase === "burning") return { kind: "proving" }
    if (move.replayedFrom === undefined) return PENDING
    return waiting(move, move.startTime, move.startTime, now)
  }
  if (withdrawal.phase === "failed") return { kind: "failed", failure: withdrawal.failure }
  if (withdrawal.phase === "submitting") {
    return withdrawal.l2TxHash ? { kind: "submitting" } : { kind: "proving" }
  }
  const spent = withdrawal.phase === "done" && move.rail === "skyEscrow"
  if (withdrawal.phase !== "finalizing_l1" && !spent) return PENDING
  return waiting(move, withdrawal.minedAt ?? withdrawal.startTime, waitingSince(withdrawal), now)
}

function waiting(
  move: Pick<MoveRecord, "rail">,
  since: number,
  proven: number,
  now: number,
): MoveState {
  if (now - since >= RELAYER_MAX_PENDING_AGE_MS)
    return { kind: "delayed", reason: "relayerDropped", dropped: true }
  if (move.rail === "executor" && now - proven >= WITHDRAWAL_DELAYED_THRESHOLD_MS)
    return { kind: "delayed", reason: "releaseLate", dropped: false }
  return PENDING
}
