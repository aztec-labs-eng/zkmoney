import { toCents, usdFromCents } from "../format"

export function formatDepositDue(amount: bigint, decimals: number): string {
  return usdFromCents(toCents(amount, decimals, true))
}

export function formatDepositSeen(amount: bigint, decimals: number): string {
  return usdFromCents(toCents(amount, decimals, false))
}
