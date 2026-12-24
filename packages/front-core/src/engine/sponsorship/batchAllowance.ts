import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { readClaimFpcAllowance, type ClaimSponsorContext, type ObsidionWallet } from "@obsidion/sdk"
import {
  deriveAllowanceState,
  type SponsoredAllowanceState,
} from "../../core/sponsorship/allowanceState"

/** Who signs a sponsored batch, and the wallet that reads for them. */
export interface BatchSigner {
  wallet: ObsidionWallet
  account: { getAddress(): AztecAddress }
}

/**
 * What is left of the allowance that pays a batch on `sponsor`'s rail. `read` is the chain read,
 * which tests replace.
 */
export async function batchAllowance(
  { wallet, account }: BatchSigner,
  sponsor: Pick<ClaimSponsorContext, "fpcAddress" | "fpcArtifact" | "payer" | "railId">,
  read = readClaimFpcAllowance,
): Promise<SponsoredAllowanceState> {
  const { fpcAddress, fpcArtifact, payer, railId } = sponsor
  return deriveAllowanceState(
    await read(wallet, fpcAddress, fpcArtifact, payer ?? account.getAddress(), railId),
  )
}
