import { type ContractArtifact, loadContractArtifact } from "@aztec-labs/aztec.js/abi"

/**
 * The Card System's Vault, loaded on first use: the card tab is lazy (B-NFR-39), and the 2 MB artifact
 * stays out of the main bundle. `scripts/refresh-card-vault.sh` copies it from the Card System repo.
 */
export async function loadCardVaultArtifact(): Promise<ContractArtifact> {
  const { default: json } = await import("./artifacts/lazy/card_vault.js")
  return loadContractArtifact(json as never)
}
