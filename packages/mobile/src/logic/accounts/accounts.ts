import type { EngineBalance } from "@obsidion/mobile-engine/protocol"
import { cents, type Figure } from "../amount/amount.ts"
import type { WalletAccount } from "../engineClient/engineClient.ts"
import { fill } from "../fill/fill.ts"
import { investNoTotal, type InvestNoTotal } from "../invest/invest.ts"
import { savingsFigure, savingsRead } from "../savings/savings.ts"
import { copy } from "./accounts.copy.ts"

/**
 * What the Wallet holds. Absent until it is read, and while its $0 may only mean that past money is
 * still to be read back.
 */
export function walletFigure(account: WalletAccount | undefined): WalletAccount["balance"] {
  const balance = account?.balance
  return balance?.rebuilding ? undefined : balance
}

/** Savings as Accounts lists it, under the Wallet: what it holds and what it earns. */
export interface SavingsAccount {
  /**
   * What Savings holds, in dollars. Absent until every vault's shares and price are known, and while
   * a $0 may only mean that a move is still to be read.
   */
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
 * Savings as Total value counts it. Until its figures are final it is still loading, even before the
 * page says it shows.
 */
export const savingsInTotal = (account: WalletAccount | undefined): SavingsAccount | undefined =>
  savingsAccount(account) ?? (account?.savings && !savingsRead(account.savings) ? {} : undefined)

/** Invest as Accounts lists it, under Savings: what it holds and the assets it lists. */
export interface InvestAccount {
  /** What the account's investing assets are worth. Absent until each held one is priced. */
  value?: Figure
  /** Why there is no `value`, once none is loading. */
  noValue?: InvestNoTotal
  /** The listed assets' names, such as "Ether". */
  note?: string
}

/** The account's Invest, for Accounts, once the page says Invest has an asset to show. */
export function investAccount(account: WalletAccount | undefined): InvestAccount | undefined {
  const invest = account?.invest
  if (!invest?.available) return undefined
  const value = invest.total
  const noValue = investNoTotal(invest)
  const note = invest.lines
    .filter((line) => !line.delisted)
    .map((line) => line.words?.name ?? line.symbol)
    .join(", ")
  return { ...(value && { value }), ...(noValue && { noValue }), ...(note && { note }) }
}

/**
 * Total value on Accounts: each account's figure added up as it shows, floored to the cent, so the
 * total is the sum of the rows. Absent until the Wallet's balance is read. An account Accounts
 * lists with no figure, Savings or Invest, counts as nothing and leaves the total climbing, as the
 * web's does, unless none is loading: its row says so. So does the Wallet while its $0 is not
 * known. Absent too while that leaves $0, which would pass for an empty account.
 */
export function totalValue(
  wallet: (Figure & Pick<EngineBalance, "rebuilding">) | undefined,
  ...accounts: readonly ((SavingsAccount & InvestAccount) | undefined)[]
): Figure | undefined {
  const listed = accounts.filter((account) => account !== undefined)
  if (!wallet || (listed.length === 0 && !wallet.rebuilding)) return wallet
  let total = cents(wallet.atomic, wallet.decimals)
  let complete = wallet.complete
  let loading = !!wallet.rebuilding
  for (const { value, noValue } of listed) {
    if (value) total += cents(value.atomic, value.decimals)
    complete &&= value ? value.complete : !!noValue
    loading ||= !value && !noValue
  }
  if (loading && total === 0n) return undefined
  return { atomic: String(total), decimals: 2, complete }
}
