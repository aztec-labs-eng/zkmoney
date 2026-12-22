import {
  DEFAULT_CONTRACTS,
  ensureContractRegisteredInPXE,
  OxideTokenContract,
  type ContractService,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"

export async function registerOxideToken(
  wallet: Pick<ObsidionWallet, "pxe" | "node">,
  contractService: Pick<ContractService, "getArtifactForContract">,
  l2Token: string,
): Promise<ContractArtifact> {
  const address = AztecAddress.fromStringUnsafe(l2Token)
  const artifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.oxideToken,
    address,
  )
  await ensureContractRegisteredInPXE(wallet.pxe, wallet.node, address, async () => artifact)
  return artifact
}

export async function getOxideToken(
  wallet: ObsidionWallet,
  contractService: Pick<ContractService, "getArtifactForContract">,
  l2Token: string,
): Promise<OxideTokenContract> {
  const artifact = await registerOxideToken(wallet, contractService, l2Token)
  return OxideTokenContract.at(AztecAddress.fromStringUnsafe(l2Token), artifact, wallet as never)
}
