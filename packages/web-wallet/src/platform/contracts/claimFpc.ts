import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import type { ContractService } from "@obsidion/sdk"

/**
 * ClaimFPC's deployed address. It resolves like any other registry contract; the wrapper exists
 * only to turn the "not deployed on this network" miss into an actionable message, because the
 * sponsored onboarding and paylink rails both fail closed without it.
 */
export async function resolveClaimFpcAddress(
  contractService: ContractService,
): Promise<AztecAddress> {
  const address = await contractService.getContractAddress(DEFAULT_CONTRACTS.claimFpc)
  if (!address) {
    throw new Error(
      "ClaimFPC has no address for this network — deploy it with " +
        "`pnpm run:deploy -n <network> --includes claimFpc`",
    )
  }
  return address
}
