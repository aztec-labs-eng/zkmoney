import type { SavingsAccount } from "@obsidion/front-core/headless"

/** The account a view shows: Main, Savings or the Verified account. */
export type WalletAccount = SavingsAccount | "verified"

/** Whether the wallet offers each account beside Main. */
export type OfferedAccounts = Record<Exclude<WalletAccount, "main">, boolean>

/** Where each account's home is. */
export const ACCOUNT_PATH: Record<WalletAccount, string> = {
  main: "/",
  savings: "/savings",
  verified: "/verified",
}

/** The accounts the switcher lists, Main first. */
export function selectAccounts(offered: OfferedAccounts): WalletAccount[] {
  return ["main", ...(["savings", "verified"] as const).filter((account) => offered[account])]
}

/** The account a route shows; an account the wallet does not offer shows Main. */
export function selectAccount(pathname: string, offered: OfferedAccounts): WalletAccount {
  return selectAccounts(offered).find((account) => ACCOUNT_PATH[account] === pathname) ?? "main"
}
