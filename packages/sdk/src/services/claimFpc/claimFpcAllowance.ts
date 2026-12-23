/**
 * One ClaimFPC rail's allowance for one user, from the contract's utilities: whether the user holds
 * a note on the rail, the AZTEC a batch can spend from it now, and the rail's configured allowance
 * and refill period.
 */
import { Contract } from "@aztec-labs/aztec.js/contracts"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"

import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import { claimFpcSpendable, hasClaimFpcAllowance } from "./claimSponsor.js"

/** Amounts are AZTEC in base units. */
export interface ClaimFpcAllowance {
  /** Whether the user holds any note on the rail. False before the first subscribe or gift. */
  subscribed: boolean
  /** The most one batch can cost now. A note that can refill counts as a full allowance. */
  spendable: bigint
  /** What a subscribe or a refill grants. */
  allowance: bigint
  /** Seconds between refills. 0: the rail never refills. */
  refillPeriod: number
}

interface RailResult {
  allowance: bigint
  refill_period: bigint
}

/** `user`'s allowance on `railId` of the ClaimFPC at `fpcAddress`, read with that instance's artifact. */
export async function readClaimFpcAllowance(
  wallet: ObsidionWallet,
  fpcAddress: AztecAddress,
  fpcArtifact: ContractArtifact,
  user: AztecAddress,
  railId: number,
): Promise<ClaimFpcAllowance> {
  const [subscribed, spendable, config] = await Promise.all([
    hasClaimFpcAllowance(wallet, fpcAddress, fpcArtifact, user, railId),
    claimFpcSpendable(wallet, fpcAddress, fpcArtifact, user, railId),
    Contract.at(fpcAddress, fpcArtifact, wallet).methods.get_config!().simulate({ from: user }),
  ])
  const rail = (config.result as { rails: RailResult[] }).rails[railId]
  if (!rail) throw new Error(`ClaimFPC at ${fpcAddress.toString()} has no rail ${railId}`)
  return {
    subscribed,
    spendable,
    allowance: BigInt(rail.allowance),
    refillPeriod: Number(rail.refill_period),
  }
}
