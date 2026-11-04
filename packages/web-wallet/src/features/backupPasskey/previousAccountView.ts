import { isDust, type BackupRotationRecord } from "@obsidion/front-core"
import { previousAccountCopy as copy, type PreviousAccountView } from "./backupPasskeyCopy"
import type { BackupRotations } from "./backupRotationStore"
import type { PreviousAccountState, PreviousHolding } from "./previousAccountWatcher"

const MAX_REFUSALS = 3

/** A rotation that no longer moves its one-key account's balance. */
const finished = (record: BackupRotationRecord) =>
  record.phase === "done" ||
  record.phase === "conflict" ||
  record.phase === "recovered" ||
  (record.phase === "attention" &&
    (record.suspended === "done" || record.suspended === "recovered"))

const held = (holding: PreviousHolding) => !isDust(holding.amount, holding.dust)

export function previousAccountView(
  state: PreviousAccountState,
  rotations: BackupRotations,
): PreviousAccountView {
  if (state.moving) return "moving"
  const { holdings, address } = state
  if (!holdings || !address) return "unread"
  // A backup session cannot claim the account's deposits: its check falls short while one waits.
  if (!holdings.some(held)) {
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

/** What a check found, as the row shows it: Main's amount, then Savings' value. */
export function heldAmounts(
  holdings: readonly PreviousHolding[],
  amount: (atomic: bigint) => string,
): string {
  return holdings
    .filter(held)
    .map((holding) => {
      if (holding.kind === "main") return amount(holding.amount)
      return holding.value === undefined
        ? copy.savingsUnpriced
        : copy.inSavings(amount(holding.value))
    })
    .join(" and ")
}
