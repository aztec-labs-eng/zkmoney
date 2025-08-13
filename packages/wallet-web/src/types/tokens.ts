import { AccountCreationAction, FaucetAction } from "./transactions"

export type Token = {
  address: string
  name: string
  symbol: string
  decimals: number
  logo?: string
}

export type Asset = {
  name: string
  symbol: string
  address: string
  decimals: number
  balance: number
  publicBalance: number
  privateBalance: number
  price: number
  change: number
  changeAmount: number
  logo: string
}

export type TokenInTxService = {
  address: string
  name: string
  symbol: string
  decimals: number
  logo: string
  amount: number
  price: number
  hasUnknownAmount?: boolean
}

export type TokenAction = "send" | "shield" | "unshield" | "redeem" | "mint" | "burn" | ""

export type EmailPaymentAction =
  | "Pay To Email"
  | "Claim With Email"
  | "Claim Back"
  | "Refunded"
  | "Claimed"

export type EmailRegistryAction = "Register Email" | "Change Email" | "Remove Email"

export type IdentityRegistryAction =
  | "Add ZKID"
  | "Remove ZKID"
  | "Remove ZKID with Address"
  | "Remove ZKID with Proof"

export type Action =
  | EmailPaymentAction
  | EmailRegistryAction
  | IdentityRegistryAction
  | TokenAction
  | FaucetAction
