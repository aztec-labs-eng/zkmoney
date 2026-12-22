import { Contract } from "@aztec-labs/aztec.js/contracts"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"

import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import { claimFpcSubscriptionUses, hasClaimFpcSubscription } from "./claimSponsor.js"

export interface ClaimFpcAllowance {
  subscribed: boolean
  uses: number
  maxTx: number
  refillPeriod: number
}

interface RailResult {
  max_tx: bigint
  refill_period: bigint
}

export async function readClaimFpcAllowance(
  wallet: ObsidionWallet,
  fpcAddress: AztecAddress,
  fpcArtifact: ContractArtifact,
  user: AztecAddress,
  railId: number,
): Promise<ClaimFpcAllowance> {
  const [subscribed, uses, config] = await Promise.all([
    hasClaimFpcSubscription(wallet, fpcAddress, fpcArtifact, user, railId),
    claimFpcSubscriptionUses(wallet, fpcAddress, fpcArtifact, user, railId),
    Contract.at(fpcAddress, fpcArtifact, wallet).methods.get_config!().simulate({ from: user }),
  ])
  const rail = (config.result as { rails: RailResult[] }).rails[railId]
  if (!rail) throw new Error(`ClaimFPC at ${fpcAddress.toString()} has no rail ${railId}`)
  return {
    subscribed,
    uses,
    maxTx: Number(rail.max_tx),
    refillPeriod: Number(rail.refill_period),
  }
}
