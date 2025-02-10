export type Balance = {
  privateBalance: number
  publicBalance: number
}

export type Balances = Map<string, Balance>

export type TotalBalanceValues = {
  totalCryptoUSD: number
  totalPublicUSD: number
  totalPrivateUSD: number
}
