import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import { ensureContractRegisteredInPXE } from "@obsidion/contracts"
import type { OxideRelay } from "@obsidion/core/types"
import type { Address, PublicClient } from "viem"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type { RelaySponsorBindings, SponsoredRelay } from "./sponsoredRelay.js"

/**
 * The sponsored relay of a deployment's `relay` contracts, for requests that `user` pays for. It registers the
 * sponsor and the ledger in the PXE: a relay call is a private call of the sponsor that calls the ledger, so the PXE
 * simulates both.
 */
export async function registerSponsoredRelay(
  wallet: ObsidionWallet,
  relay: Pick<OxideRelay, "sponsor" | "ledger">,
  artifacts: { sponsor: () => Promise<ContractArtifact>; ledger: () => Promise<ContractArtifact> },
  user: AztecAddress,
  l1Client: PublicClient,
): Promise<SponsoredRelay> {
  const sponsor = AztecAddress.fromStringUnsafe(relay.sponsor)
  const [sponsorArtifact, l1] = await Promise.all([
    artifacts.sponsor(),
    wallet.node.getL1ContractAddresses(),
    ensureContractRegisteredInPXE(
      wallet.pxe,
      wallet.node,
      AztecAddress.fromStringUnsafe(relay.ledger),
      artifacts.ledger,
    ),
  ])
  await ensureContractRegisteredInPXE(wallet.pxe, wallet.node, sponsor, async () => sponsorArtifact)
  return {
    sponsor: Contract.at(sponsor, sponsorArtifact, wallet) as unknown as RelaySponsorBindings,
    user,
    l1Client,
    rollup: l1.rollupAddress.toString() as Address,
  }
}
