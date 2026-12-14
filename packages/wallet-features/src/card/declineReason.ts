import copy from "./declineReason.copy"

export type DeclineCode = keyof typeof copy

/**
 * The card-api's decline reasons by name. The Card System may send a code in any case, with dashes
 * or spaces. A compliance block and a ban both read as `restricted`, in the neutral words that the
 * compliance requirements set: they never name the reason.
 */
const ALIASES: Readonly<Record<string, DeclineCode>> = {
  insufficient_funds: "insufficient_funds",
  no_funds: "insufficient_funds",
  per_txn_cap: "per_txn_cap",
  txn_cap: "per_txn_cap",
  per_transaction_cap: "per_txn_cap",
  per_day_cap: "per_day_cap",
  day_cap: "per_day_cap",
  daily_cap: "per_day_cap",
  program_ceiling: "program_ceiling",
  ceiling: "program_ceiling",
  card_locked: "card_locked",
  locked: "card_locked",
  card_inactive: "card_inactive",
  card_not_active: "card_inactive",
  exit_pending: "exit_pending",
  exit_lock: "exit_pending",
  shortfall: "shortfall",
  unpaid_shortfall: "shortfall",
  banned: "restricted",
  compliance: "restricted",
  paused: "restricted",
  program_paused: "restricted",
  restricted: "restricted",
  system: "system",
  system_decline: "system",
  timeout: "system",
  provider: "provider",
  provider_decline: "provider",
  network: "provider",
}

/** The code behind a reason string; `unknown` for one this build does not know. */
export function declineCode(reason: string | undefined): DeclineCode {
  if (!reason) return "unknown"
  const key = reason
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
  return ALIASES[key] ?? "unknown"
}

/** A declined purchase's reason in plain words. */
export function declineWords(reason: string | undefined): string {
  return copy[declineCode(reason)]
}
