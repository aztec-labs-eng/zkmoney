/** The fee declaration of a `refuel` tx. */
import { Gas, GasFees } from "@aztec-labs/stdlib/gas"
import { FEE_MULTIPLIER } from "@obsidion/core/constants"

/** The most gas a `refuel` may declare: the contract's `REFUEL_GAS`. A literal, so the wallet's
 *  boot bundle needs no ClaimFPC artifact. */
export const CLAIM_FPC_REFUEL_GAS = { daGas: 224, l2Gas: 659123 } as const

/** The `fee` of a `refuel` send: `CLAIM_FPC_REFUEL_GAS` as its limits, at `maxFeesPerGas`. */
export function claimFpcRefuelFee(maxFeesPerGas: GasFees): {
  gasSettings: { gasLimits: Gas; teardownGasLimits: Gas; maxFeesPerGas: GasFees }
} {
  return {
    gasSettings: {
      gasLimits: new Gas(CLAIM_FPC_REFUEL_GAS.daGas, CLAIM_FPC_REFUEL_GAS.l2Gas),
      teardownGasLimits: Gas.empty(),
      maxFeesPerGas,
    },
  }
}

/** The most a `refuel` send at `maxFeesPerGas` can pay. The contract refuses a refuel that claims
 *  less than this. */
export function claimFpcRefuelMaxFee(maxFeesPerGas: GasFees): bigint {
  const { gasLimits } = claimFpcRefuelFee(maxFeesPerGas).gasSettings
  return gasLimits.computeFee(maxFeesPerGas).toBigInt()
}

/**
 * The fee-per-gas that the `refuel` of a deposit of `amount` declares: what an unsponsored tx
 * declares now, `FEE_MULTIPLIER` x `baseFees`. Undefined while the deposit cannot pay for a refuel
 * at that price, so the claim waits for cheaper blocks.
 */
export function claimFpcRefuelFees(amount: bigint, baseFees: GasFees): GasFees | undefined {
  const market = baseFees.mul(FEE_MULTIPLIER)
  return amount >= claimFpcRefuelMaxFee(market) ? market : undefined
}
