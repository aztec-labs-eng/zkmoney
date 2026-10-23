import { useSyncExternalStore } from "react"

export const WITHDRAWALS_ONLY_AT = Date.parse("2026-10-26T07:50:00Z")
export const WITHDRAWALS_ONLY_TITLE = "Deposits and payments are disabled"
export const WITHDRAWALS_ONLY_MESSAGE =
  "This wallet is in maintenance from October 26, 2026 at 07:50 UTC. " +
  "You can still withdraw funds to Ethereum. " +
  "Deposits, sends, receives, Savings moves, and new payment links are disabled."

export function withdrawalsOnly(now = Date.now()): boolean {
  return now >= WITHDRAWALS_ONLY_AT
}

export class WithdrawalsOnlyError extends Error {
  constructor() {
    super(WITHDRAWALS_ONLY_MESSAGE)
  }
}

export function assertBeforeCutoff(): void {
  if (withdrawalsOnly()) throw new WithdrawalsOnlyError()
}

export function assertOperationBeforeCutoff(flow: string): void {
  if (flow !== "withdraw" && flow !== "paylink-claim-l1") assertBeforeCutoff()
}

function subscribe(listener: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const check = () => {
    clearTimeout(timer)
    listener()
    if (!withdrawalsOnly())
      timer = setTimeout(check, Math.min(WITHDRAWALS_ONLY_AT - Date.now(), 2_147_483_647))
  }
  check()
  window.addEventListener("focus", check)
  window.addEventListener("pageshow", check)
  document.addEventListener("visibilitychange", check)
  return () => {
    clearTimeout(timer)
    window.removeEventListener("focus", check)
    window.removeEventListener("pageshow", check)
    document.removeEventListener("visibilitychange", check)
  }
}

export function useWithdrawalsOnly(): boolean {
  return useSyncExternalStore(subscribe, withdrawalsOnly)
}
