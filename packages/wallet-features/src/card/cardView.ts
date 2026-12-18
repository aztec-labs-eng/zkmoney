/** One gateway checkpoint. Unknown accounting must not produce a spendable amount. */
export interface CardVaultSnapshot {
  id: string
  status: string
  admitted_cash: string | null
  raw_token_cash: string | null
  holds: string
  unpaid_debits: string
  unpaid_credits: string
  withdrawals: string
  accounting_blocked: boolean | null
  height: string | null
  block_time: string | null
}
export interface CardSnapshot {
  holderStatus: string
  caps: { revision: string; perTransaction: string; perDay: string; processorStatus: string } | null
  cards: {
    id: string
    status: string
    user_lock_desired: boolean
    provider_restriction: "none" | "locked" | "closed" | "unknown"
    user_intent_revision: string
  }[]
  vaults: CardVaultSnapshot[]
}
export const INDEPENDENT_EXIT_SECONDS = 35n * 24n * 60n * 60n
const amount = (value: string | null): bigint | undefined =>
  value !== null && /^(0|[1-9][0-9]*)$/.test(value) ? BigInt(value) : undefined

/** Included credits remain pending. Raw receipts never become admitted cash in this selector. */
export function cardFunds(vault: CardVaultSnapshot, fresh: boolean) {
  const cash = amount(vault.admitted_cash)
  const holds = amount(vault.holds)
  const debits = amount(vault.unpaid_debits)
  const reserved = amount(vault.withdrawals)
  const credits = amount(vault.unpaid_credits)
  if (
    !fresh ||
    vault.accounting_blocked !== false ||
    vault.height === null ||
    cash === undefined ||
    holds === undefined ||
    debits === undefined ||
    reserved === undefined
  ) {
    return { available: undefined, cash, pendingCredits: credits }
  }
  const available = cash - holds - debits - reserved
  return { available: available < 0n ? 0n : available, cash, pendingCredits: credits }
}

export type IndependentExit = {
  state: "submitted" | "included" | "unknown" | "finalized" | "collected" | "cancelled"
  includedAt?: bigint
  requested: bigint
  collected: bigint
}
/** Uses chain inclusion and actual collected amounts. Gateway availability is not an input. */
export function independentExitView(exit: IndependentExit, chainTime: bigint) {
  const remaining = exit.requested - exit.collected
  if (exit.state === "cancelled") return { state: "cancelled" as const, remaining }
  if (exit.state === "collected" && remaining === 0n)
    return { state: "completed" as const, remaining }
  if (exit.state === "unknown") return { state: "unknown" as const, remaining }
  if (exit.includedAt === undefined || exit.state === "submitted")
    return { state: "pending" as const, remaining }
  const maturesAt = exit.includedAt + INDEPENDENT_EXIT_SECONDS
  return {
    state: chainTime >= maturesAt ? ("ready" as const) : ("waiting" as const),
    remaining,
    maturesAt,
  }
}

/** A dispute case does not imply a credit. Controller and gateway changes finish separately. */
export function recoveryProgress(
  accountChanged: boolean,
  controllerChanged: boolean,
  gatewayChanged: boolean,
) {
  return {
    accountChanged,
    controllerChanged,
    gatewayChanged,
    complete: accountChanged && controllerChanged && gatewayChanged,
  }
}
