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
}

/**
 * Wrap a promise with a hard timeout that rejects with a labeled error.
 * Mirrors the helper in SweepManager — duplicated to avoid a cross-package
 * import for one tiny utility.
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms`))
    }, ms)
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  }) as Promise<T>
}
