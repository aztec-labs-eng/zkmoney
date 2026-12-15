import { cents, type Figure } from "../amount/amount.ts"
import type { WalletAccount } from "../engineClient/engineClient.ts"
import { fill } from "../fill/fill.ts"
import { investFigure } from "../invest/invest.ts"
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

/** Invest as Accounts lists it, under Savings: what it holds and the assets it lists. */
export interface InvestAccount {
  /** What the account's investing assets are worth. Absent until each held one is priced. */
  value?: Figure
  /** The listed assets' names, such as "Ether". */
  note?: string
}

/** The account's Invest, for Accounts, once the page says Invest has an asset to show. */
export function investAccount(account: WalletAccount | undefined): InvestAccount | undefined {
  const invest = account?.invest
  if (!invest?.available) return undefined
  const value = investFigure(invest)
  const note = invest.lines
    .filter((line) => !line.delisted)
    .map((line) => line.words?.name ?? line.symbol)
    .join(", ")
  return { ...(value && { value }), ...(note && { note }) }
}

/**
 * Total value on Accounts: each account's figure added up as it shows, floored to the cent, so the
 * total is the sum of the rows. Absent until the Wallet's balance is read, and still climbing while
 * an account Accounts lists, Savings or Invest, has no figure.
 */
export function totalValue(
  wallet: Figure | undefined,
  ...accounts: readonly (SavingsAccount | InvestAccount | undefined)[]
): Figure | undefined {
  const listed = accounts.filter((account) => account !== undefined)
  if (!wallet || listed.length === 0) return wallet
  let total = cents(wallet.atomic, wallet.decimals)
  let complete = wallet.complete
  for (const { value } of listed) {
    if (!value) return { ...wallet, complete: false }
    total += cents(value.atomic, value.decimals)
    complete &&= value.complete
  }
  return { atomic: String(total), decimals: 2, complete }
}
