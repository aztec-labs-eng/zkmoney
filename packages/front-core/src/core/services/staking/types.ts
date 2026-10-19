import type { StakeApy } from "@obsidion/sdk"

/** What a stake costs and mints, priced on L1 before the burn. Base units throughout. */
export interface StakeQuote {
  /** DAI the burn removes from the private balance. */
  amount: bigint
  /** The portal's cut on the withdrawal. */
  sourceCut: bigint
  /** DAI the release pays the relayer. */
  releaseTip: bigint
  /** DAI the release leaves at the escrow. */
  escrowFunding: bigint
  /** DAI the escrow pays whoever runs it. */
  escrowTip: bigint
  /** Vault shares the stake mints at today's price. */
  shares: bigint
  /** The least shares the escrow accepts; below it the stake reverts and the DAI stays recoverable. */
  minShares: bigint
  /** AZTEC the minted shares are worth. */
  assets: bigint
  /** Every DAI deduction before the swap: `sourceCut + releaseTip + escrowTip`. */
  fee: bigint
}

export interface StakingPosition {
  /** Vault shares the staking account holds. */
  shares: bigint
  /** AZTEC those shares redeem for at the vault's current price. */
  assets: bigint
  /** AZTEC the account's finished stakes put in, at their quotes; absent before any finishes. */
  costBasis?: bigint
  /** The vault's realized APY over the trailing week; absent without a day of history. */
  apy?: StakeApy
  readAt: number
}
