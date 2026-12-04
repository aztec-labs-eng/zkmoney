import type { SavingsAccount } from "@obsidion/front-core/headless"

/** The account a view shows: Main, Savings or the Verified account. */
export type WalletAccount = SavingsAccount | "verified"
