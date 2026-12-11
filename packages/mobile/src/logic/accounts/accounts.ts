import { cents, type Figure } from "../amount/amount.ts"
import type { WalletAccount } from "../engineClient/engineClient.ts"
import { fill } from "../fill/fill.ts"
import { savingsFigure } from "../savings/savings.ts"
import { copy } from "./accounts.copy.ts"

/** Savings as Accounts lists it, under the Wallet: what it holds and what it earns. */
export interface SavingsAccount {
  /** What Savings holds, in dollars. Absent until every vault's shares and price are known. */
  value?: Figure
  /**
   * The line under its name, in the good color: "Earning 4.5% combined", or the best rate a move in
   * would earn while nothing earns yet. Absent until a rate is read.
   */
  earning?: string
}

/** The account's Savings, for Accounts, while the page says Savings shows. */
export function savingsAccount(account: WalletAccount | undefined): SavingsAccount | undefined {
  const savings = account?.savings
  if (!savings?.shown) return undefined
  const { rateText, offeredText } = savings
  const earning = rateText
    ? fill(copy.earning, { rate: rateText })
    : offeredText
    ? fill(copy.offered, { rate: offeredText })
    : undefined
  const value = savingsFigure(savings)
  return { ...(value && { value }), ...(earning && { earning }) }
}

/**
 * Total value on Accounts: each account's figure added up as it shows, floored to the cent, so the
 * total is the sum of the rows. Absent until the Wallet's balance is read, and still climbing while
 * Savings has no figure.
 */
export function totalValue(
  wallet: Figure | undefined,
  savings: SavingsAccount | undefined,
): Figure | undefined {
  if (!wallet || !savings) return wallet
  const { value } = savings
  if (!value) return { ...wallet, complete: false }
  return {
    atomic: String(cents(wallet.atomic, wallet.decimals) + cents(value.atomic, value.decimals)),
    decimals: 2,
    complete: wallet.complete && value.complete,
  }
}
