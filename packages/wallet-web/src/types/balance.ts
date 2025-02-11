export type Balance = {
  privateBalance: number
  publicBalance: number
}

export type Balances = { [key: string]: Balance }

export type TotalBalanceValues = {
  totalCryptoUSD: number
  totalPublicUSD: number
  totalPrivateUSD: number
}
