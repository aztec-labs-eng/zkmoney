import { loadContractArtifact, type ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"

/**
 * The card Vault's artifact. The 5 MB JSON loads on the first call, through a wrapper module so it
 * stays its own lazy chunk (the same indirection `services/utils.ts` explains), and a screen that
 * never opens the card never fetches it.
 */
export async function loadVaultArtifact(): Promise<ContractArtifact> {
  const { default: compiled } = await import("./lazyVault.js")
  return loadContractArtifact(compiled as unknown as NoirCompiledContract)
}
