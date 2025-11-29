import { ImageSourcePropType } from "react-native"

export type TransactionState = "summary" | "sending" | "success" | "failed"
export enum TransactionEnum {
  Summary = "summary",
  Sending = "sending",
  Success = "success",
  Failed = "failed",
}

export interface Network {
  name: string
  icon: string | ImageSourcePropType
  chainId: string
  networkFee: number // I know this would not be here
}

export interface ObsidionWallet {
  accounts: Account[]
  preferences: Preferences
  addressBook: Contact[]
  selectedNetwork: Network
  networks: Network[]
}

export interface Contact {
  name: string
  email: string
  phone: string
  address: string
  favourite: boolean
}

// this will be a total acocunt balances
export interface Account {
  name: string
  address: string
  icon: string | ImageSourcePropType
  totalBalance: Balance //total account balance
  transactions: Transaction[]
}

// is this something that needs to be calculated, ow we can just
// dynamically render the sum of both
export interface Balance {
  total: number
  private: number
  public: number
}

export interface Transaction {
  type: "sent" | "received"
  amount: number
  recipient?: string
  sender?: string
  currency: string
  fiatAmount: number
  token: Token
  timestamp: string
  network: string
  status: "pending" | "completed" | "failed"
}

export interface Preferences {
  fiatCurrency: string
  fiatCurrencyIcon: string
  fiatCurrencyName: string
}

export interface Token {
  name: string
  symbol: string
  logo: string | ImageSourcePropType
  balances: Balance //this is localised token balance
  fiatValue: number
  address: string
  decimals: number
}
