import { cents, type Figure } from "../amount/amount.ts"
import type { WalletAccount } from "../engineClient/engineClient.ts"

/** Savings as Accounts lists it, under the Wallet: what it holds and what it earns. */
export interface SavingsAccount {
  /** What Savings holds, in dollars. */
  value: Figure
  /** The line under its name, in the good color, such as "Earning 4.5% combined". */
  earning: string
}

/**
 * The account's Savings, for Accounts. The page reports no Savings, so there is none, and Accounts
 * lists the Wallet alone. This is where Savings plugs in once the page reports it.
 */
export function savingsAccount(account: WalletAccount | undefined): SavingsAccount | undefined {
  return undefined
}

/**
 * Total value on Accounts: each account's figure added up as it shows, floored to the cent, so the
 * total is the sum of the rows. Absent until the Wallet's balance is read.
 */
export function totalValue(
  wallet: Figure | undefined,
  savings: SavingsAccount | undefined,
): Figure | undefined {
  if (!wallet || !savings) return wallet
  const { value } = savings
  return {
    atomic: String(cents(wallet.atomic, wallet.decimals) + cents(value.atomic, value.decimals)),
    decimals: 2,
    complete: wallet.complete && value.complete,
  }
}
