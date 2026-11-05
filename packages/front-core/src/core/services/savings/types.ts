export type SavingsDirection = "in" | "out"

export interface SavingsPosition {
  /** Shares held privately, 18 decimals. */
  shares: bigint
  /** What the shares redeem for at the vault's current price. */
  value: bigint
  /** What one `SHARE` redeems for; prices a deposit's shares before they are claimed. */
  sharePrice: bigint
  /** Yearly yield; absent where the vault publishes none. */
  apy?: number
  readAt: number
  /** When the balance store last wrote the shares, ms; a claim counts as on its way until then. */
  sharesReadAt?: number
}

/** The vault's side of a position: what a share redeems for and the rate, read on L1. */
export type SavingsPrice = Pick<SavingsPosition, "sharePrice" | "apy" | "readAt">

/** What a move costs and leaves, priced on L1 before the burn. Base units throughout. */
export interface SavingsQuote {
  direction: SavingsDirection
  /** What the source burns. */
  amount: bigint
  /** The USD value of `amount`. */
  value: bigint
  /** What lands, in USD. */
  net: bigint
  /** Every deduction: `value - net`. */
  fee: bigint
}
