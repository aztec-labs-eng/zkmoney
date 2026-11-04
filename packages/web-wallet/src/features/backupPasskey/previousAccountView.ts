import { isDust, type BackupRotationRecord } from "@obsidion/front-core"
import type { BackupRotations } from "./backupRotationStore"
import type { PreviousAccountState, PreviousHolding } from "./previousAccountWatcher"

const MAX_REFUSALS = 3

/**
 * Where the Passkeys panel's previous-account row stands: `unread` before a check read it,
 * `incomplete` or `backupUnclaimed` when it found nothing but deposits may wait unclaimed,
 * `rotationsUnread` while this device's rotations cannot be read, `resume` while an unfinished
 * rotation still moves the balance itself, `refused` after a spend refusal, `stuck` once its
 * retries ran out, `failed` after any other failed move.
 */
export type PreviousAccountView =
  | "unread"
  | "empty"
  | "incomplete"
  | "backupUnclaimed"
  | "moving"
  | "move"
  | "resume"
  | "rotationsUnread"
  | "backupSession"
  | "refused"
  | "stuck"
  | "failed"

/** A rotation that no longer moves its one-key account's balance. */
const finished = (record: BackupRotationRecord) =>
  record.phase === "done" ||
  record.phase === "conflict" ||
  record.phase === "recovered" ||
  (record.phase === "attention" &&
    (record.suspended === "done" || record.suspended === "recovered"))

/** What a check found worth a move, Main first. */
export const heldHoldings = (holdings: readonly PreviousHolding[] | undefined) =>
  (holdings ?? []).filter((holding) => !isDust(holding.amount, holding.dust))

export function previousAccountView(
  state: PreviousAccountState,
  rotations: BackupRotations,
): PreviousAccountView {
  if (state.moving) return "moving"
  const { holdings, address } = state
  const found = heldHoldings(holdings).length > 0
  if (!found && state.checkFailed) return "incomplete"
  if (!holdings || !address) return "unread"
  // A backup session cannot claim the account's deposits: its check falls short while one waits.
  if (!found) {
    if (!state.claimsIncomplete) return "empty"
    return state.signs ? "incomplete" : "backupUnclaimed"
  }
  if (!state.signs) return "backupSession"
  if (typeof rotations === "string") return "rotationsUnread"
  const owns = (record: BackupRotationRecord) =>
    record.rotation?.builtOver.l2Address.toLowerCase() === address.toLowerCase()
  // Two movers would ask for two prompts: an unfinished rotation keeps moving this balance itself.
  if (rotations.some((record) => owns(record) && !finished(record))) return "resume"
  if (state.refusals >= MAX_REFUSALS || (state.cap !== undefined && state.cap < 1n)) return "stuck"
  const last = state.lastResult
  if (last?.kind === "refused" && last.reason === "spend") return "refused"
  if (last?.kind === "refused" || last?.kind === "failed") return "failed"
  return "move"
}
