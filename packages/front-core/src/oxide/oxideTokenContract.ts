import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  DEFAULT_CONTRACTS,
  ensureContractRegisteredInPXE,
  OxideTokenContract,
  type ContractService,
  type ObsidionWallet,
} from "@obsidion/sdk"

/** The deployment's L2 token, registered in this PXE: it sends a SIPA's `SIPA` event. */
export async function registeredOxideToken(
  wallet: ObsidionWallet,
  contractService: Pick<ContractService, "getArtifactForContract">,
  l2Token: string,
): Promise<OxideTokenContract> {
  const address = AztecAddress.fromStringUnsafe(l2Token)
  const artifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.oxideToken,
    address,
  )
  await ensureContractRegisteredInPXE(wallet.pxe, wallet.node, address, async () => artifact)
  return OxideTokenContract.at(address, artifact, wallet as never)
}
