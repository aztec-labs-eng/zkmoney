import { createContext, useContext } from "react"
import type { StakeQuote, StakingPosition, WithdrawalRecord } from "@obsidion/front-core"
import type { Address } from "viem"

/** Same words as the withdraw sheet's stage line. */
export type StakeStage = "building" | "proving" | "submitting"

/** Fees rose between the review and the confirm; the sheet shows the new quote to confirm again. */
export class StakeQuoteChangedError extends Error {
  constructor(readonly quote: StakeQuote) {
    super("The stake's price changed. Review the new figures and confirm again.")
  }
}

export interface StakingSource {
  /** The L1 account that holds this wallet's vault shares. */
  stakingAccount(): Promise<Address>
  read(): Promise<StakingPosition>
  quote(amount: bigint): Promise<StakeQuote>
  stake(amount: bigint, onStage: (stage: StakeStage) => void): Promise<WithdrawalRecord>
}

export interface StakingState {
  /** Null where the deployment has no staking contracts; every staking surface stays hidden then. */
  source: StakingSource | null
  /** Null until the first read answers. */
  position: StakingPosition | null
  /** Stakes still on their way into the vault. */
  pending: WithdrawalRecord[]
  refresh: () => void
}

export const StakingContext = createContext<StakingState>({
  source: null,
  position: null,
  pending: [],
  refresh: () => {},
})

export const useStaking = (): StakingState => useContext(StakingContext)
