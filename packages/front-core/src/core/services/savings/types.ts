import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { SavingsMove } from "../../../oxide/savingsMoves"
import type { SavingsMoveStorage } from "./SavingsMoveStorage"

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

/** A Sky escrow move's quote: every figure in DAI, which both its releases pay out. */
export interface EscrowSavingsQuote extends SavingsQuote {
  /** The L1 token every figure is in. */
  unit: Address
  /** What the release pays the relayer. */
  releaseTip: bigint
  /** What the escrow pays whoever runs it. */
  escrowTip: bigint
  /** What the release leaves at the escrow. */
  escrowFunding: bigint
}

/** A Sky escrow move this front made or rebuilt. `withdrawalLocalId` is its burn's record and this store's key. */
export interface SavingsMoveRecord extends SavingsMove {
  startTime: number
  /** When the destination claimed the deposit. */
  endTime?: number
  /** The quote's DAI value and what it said would land; absent on a move adopted from a rescan. */
  value?: string
  net?: string
  /** What the last settle pass found, for a row to show while the move is pending. */
  lastCheck?: { at: number; message: string }
  /** Carried from a retired rollup's database, where the record ended. */
  retired?: true
}

/**
 * The Sky escrow path a front composes over its deployments, kept so shares and moves made through
 * it stay readable and can leave: it moves out only.
 */
export interface SavingsSource {
  /** The Sky feature that names the position. */
  featureId: string
  /** The Savings bridge: its L2 token is the shares held, and its portal caps a burn. */
  savings: OxideEnvTuple
  moves: SavingsMoveStorage
  readPrice(): Promise<SavingsPrice>
  quoteOut(amount: bigint): Promise<EscrowSavingsQuote>
  /** Burns shares into a Sky escrow and records the move. The relayer runs the rest; `settle` claims it. */
  moveOut(amount: bigint, onStage: (stage: SavingsMoveStage) => void): Promise<SavingsMoveRecord>
  /** Claims the deposits of moves whose escrows have run. */
  settle(): Promise<void>
}
