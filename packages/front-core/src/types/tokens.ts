import type { FaucetAction } from "./transactions"

export type Token = {
  address: string
  name: string
  symbol: string
  decimals: number
  logo?: string
}

export type TokenInTxService = {
  address: string
  name: string
  symbol: string
  decimals: number
  logo: string
  hasUnknownAmount?: boolean
}

export type TokenAction = "send" | "receive"

export type PaylinkAction =
  | "Pay To Email"
  | "Claim With Email"
  | "Claim Back"
  | "Refunded"
  | "Claimed"

export type Action = PaylinkAction | TokenAction | FaucetAction
