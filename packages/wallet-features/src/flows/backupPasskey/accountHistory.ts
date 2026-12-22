import {
  isDust,
  type BackupRotationRecord,
  type PreviousMove,
  type SavedRotations,
} from "@obsidion/front-core/headless"
import type {
  MoveForecast,
  MoveRun,
  PreviousAccountState,
  PreviousHolding,
} from "./previousAccountWatcher"

const MAX_REFUSALS = 3

export type FoundNote = "backupSession" | "refused" | "stuck" | "failed"

export interface MoveRowView {
  kind: PreviousHolding["kind"]
  state: "moved" | "partial" | "none" | "working" | "preparing" | "confirming"
}

export interface ApprovalsLeft {
  count: number
  upper: boolean
}

export type CheckStatus =
  | { kind: "settingUp" }
  | { kind: "setupUnread" }
  | { kind: "unchecked" }
  | { kind: "checking" }
  | { kind: "incomplete" }
  | { kind: "unclaimed" }
  | { kind: "empty" }
  | {
      kind: "found"
      held: readonly PreviousHolding[]
      note?: FoundNote
      action?: "move" | "retry" | "continue"
      forecast?: MoveForecast
      rows?: readonly MoveRowView[]
    }
  | {
      kind: "moving"
      rows: readonly MoveRowView[]
      left?: ApprovalsLeft
      earlier?: true
    }
  | { kind: "moved" }

export type AccountHistory =
  | { kind: "none" }
  | { kind: "rotation"; earlier: string; status: CheckStatus }

const finished = (record: BackupRotationRecord) =>
  record.phase === "done" ||
  record.phase === "conflict" ||
  record.phase === "recovered" ||
  (record.phase === "attention" &&
    (record.attention === "corrupt" ||
      record.suspended === "done" ||
      record.suspended === "recovered"))

const owns = (record: BackupRotationRecord, earlier: string) =>
  record.rotation?.builtOver.l2Address.toLowerCase() === earlier.toLowerCase()

const worthMoving = (holding: PreviousHolding) => !isDust(holding.amount, holding.dust)

export function selectAccountHistory(
  state: PreviousAccountState,
  saved: string | undefined,
  rotations: SavedRotations,
): AccountHistory {
  const earlier = state.address ?? saved
  if (!earlier) return { kind: "none" }
  return { kind: "rotation", earlier, status: checkStatus(state, earlier, rotations) }
}

function rowsOf(run: MoveRun, moving: boolean): MoveRowView[] {
  let active = moving && !run.earlier
  return run.rows.map(({ kind, done, moved, phase }): MoveRowView => {
    if (done) return { kind, state: "moved" }
    if (active) {
      active = false
      return { kind, state: phase ?? "working" }
    }
    return { kind, state: moved > 0 ? "partial" : "none" }
  })
}

function approvalsLeftOf({ forecast, run }: PreviousAccountState): ApprovalsLeft | undefined {
  if (!forecast || !run) return undefined
  const preparing = run.rows.some(({ phase }) => phase === "preparing") ? 1 : 0
  const count = forecast.approvals - run.approvals + preparing
  return count > 0 ? { count, upper: forecast.upper } : undefined
}

const movedSome = (run: MoveRun) => run.rows.some(({ done, moved }) => done || moved > 0)

function checkStatus(
  state: PreviousAccountState,
  earlier: string,
  rotations: SavedRotations,
): CheckStatus {
  if (state.moving) {
    const left = approvalsLeftOf(state)
    return {
      kind: "moving",
      rows: state.run ? rowsOf(state.run, true) : [],
      ...(left && { left }),
      ...(state.run?.earlier && { earlier: true }),
    }
  }
  if (state.checking) return { kind: "checking" }
  if (typeof rotations === "string") return { kind: "setupUnread" }
  if (rotations.some((record) => owns(record, earlier) && !finished(record))) {
    return { kind: "settingUp" }
  }
  const held = (state.holdings ?? []).filter(worthMoving)
  if (held.length === 0) {
    if (state.checkFailed) return { kind: "incomplete" }
    if (state.moved && !state.claimsIncomplete) return { kind: "moved" }
    if (!state.holdings || !state.address) return { kind: "unchecked" }
    if (!state.claimsIncomplete) return { kind: "empty" }
    return state.signs ? { kind: "incomplete" } : { kind: "unclaimed" }
  }
  const found = (note?: FoundNote, action?: "move" | "retry" | "continue"): CheckStatus => ({
    kind: "found",
    held,
    ...(note && { note }),
    ...(action && { action }),
    ...(state.forecast && { forecast: state.forecast }),
    ...(state.run && { rows: rowsOf(state.run, false) }),
  })
  if (!state.signs) return found("backupSession")
  if (state.refusals >= MAX_REFUSALS || (state.cap !== undefined && state.cap < 1n)) {
    return found("stuck")
  }
  const last = state.lastResult
  if (last?.kind === "refused" && last.reason === "spend") return found("refused", "retry")
  if (last?.kind === "refused" || last?.kind === "failed") return found("failed", "retry")
  return found(undefined, state.run && movedSome(state.run) ? "continue" : "move")
}

export function previousMoveOf(history: AccountHistory): PreviousMove | undefined | "unread" {
  if (history.kind !== "rotation") return undefined
  const { status, earlier: address } = history
  if (status.kind === "setupUnread" || status.kind === "checking") return "unread"
  if (status.kind === "moving") return { address, state: "moving" }
  if (status.kind === "found" && status.action) return { address, state: "left" }
  if (status.kind === "moved") return { address, state: "moved" }
  return undefined
}

export function selectHistoryRow(history: AccountHistory): "none" | "one" | "found" {
  if (history.kind === "none") return "none"
  return history.status.kind === "found" ? "found" : "one"
}

export function selectHeldTotal(held: readonly PreviousHolding[]): bigint | undefined {
  let total = 0n
  for (const holding of held) {
    const value = holding.kind === "main" ? holding.amount : holding.value
    if (value === undefined) return undefined
    total += value
  }
  return total
}
