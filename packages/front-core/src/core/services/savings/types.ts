import type { Address } from "viem"

export type SavingsDirection = "in" | "out"

/** Same words as `WithdrawStage`; a sheet's stage line reads them unchanged. */
export type SavingsMoveStage = "building" | "proving" | "submitting"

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
  /** What the source's withdrawal executor takes from the burn. */
  withdrawalFee: bigint
  /** Who receives `withdrawalFee`. */
  feeBeneficiary?: Address
  /** What lands, in USD. */
  net: bigint
  /** Every deduction: `value - net`. */
  fee: bigint
}

/** The amount does not cover the move's fees, which come to `fee`. */
export class SavingsFeeError extends Error {
  constructor(readonly fee: bigint) {
    super("The amount does not cover the move's fees")
  }
}
