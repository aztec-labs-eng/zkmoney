import type { ContractService } from "@obsidion/sdk"
import type { ObsidionWalletBackend } from "../../src/ObsidionWalletBackend"
import assert from "assert"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

export async function registerContracts(
  contractService: ContractService,
  wallet: ObsidionWalletBackend,
): Promise<void> {
  // there are two contracts that need to be registered on the pxe
  // 1. the bridge contract
  const bridgeArtifact = await contractService.getArtifactForContract("obsidionTokenBridge")

  const bridgeAddress = process.env.BRIDGE_ADDRESS
  assert(bridgeAddress, "BRIDGE_ADDRESS is not set")
  const bridgeInstance = await wallet.node.getContract(AztecAddress.fromString(bridgeAddress))
  if (bridgeInstance) {
    await wallet.pxe.registerContract({ instance: bridgeInstance, artifact: bridgeArtifact })
  }

  // 2. the token contract
  const tokenArtifact = await contractService.getArtifactForContract("USDC")
  const tokenAddress = process.env.TOKEN_ADDRESS
  assert(tokenAddress, "TOKEN_ADDRESS is not set")
  const tokenInstance = await wallet.node.getContract(AztecAddress.fromString(tokenAddress))
  if (tokenInstance) {
    await wallet.pxe.registerContract({ instance: tokenInstance, artifact: tokenArtifact })
  }

  // the bridge contract is the contract that will be used to bridge the tokens
  // the token contract is the contract that will be used to bridge the tokens
  // the bridge contract is the contract that will be used to bridge the tokens
  // the token contract is the contract that will be used to bridge the tokens
}
