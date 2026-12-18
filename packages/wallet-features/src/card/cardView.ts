import type { CardStateSnapshot } from "@obsidion/front-core/headless"

export type CardSnapshot = CardStateSnapshot
export type CardVaultSnapshot = CardStateSnapshot["vaults"][number]
const amount = (value: string | null): bigint | undefined =>
  value !== null && /^(0|[1-9][0-9]*)$/.test(value) ? BigInt(value) : undefined

/** Included credits remain pending. Raw receipts never become admitted cash in this selector. */
export function cardFunds(vault: CardVaultSnapshot, fresh: boolean) {
  const cash = amount(vault.admitted_cash)
  const available = amount(vault.available.purchase)
  const credits = amount(vault.unpaid_credits)
  if (
    !fresh ||
    vault.observation.state !== "current" ||
    vault.accounting_blocked !== false ||
    vault.height === null ||
    cash === undefined ||
    available === undefined
  ) {
    return { available: undefined, cash, pendingCredits: credits }
  }
  return { available, cash, pendingCredits: credits }
}

export type IndependentExit = {
  state: "submitted" | "included" | "unknown" | "finalized" | "collected" | "cancelled"
  maturesAt?: bigint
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
  if (exit.maturesAt === undefined || exit.state === "submitted")
    return { state: "pending" as const, remaining }
  const maturesAt = exit.maturesAt
  return {
    state: chainTime >= maturesAt ? ("ready" as const) : ("waiting" as const),
    remaining,
    maturesAt,
  }
}

/** Account, controller, and gateway changes finish separately. */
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
