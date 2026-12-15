import { loadContractArtifact, type ContractArtifact } from "@aztec-labs/aztec.js/abi"
import registry from "./card_registry-CardRegistry.json" with { type: "json" }
import pocket from "./pocket-Pocket.json" with { type: "json" }
import vault from "./vault-Vault.json" with { type: "json" }

/**
 * The card contracts' artifacts. Each JSON file is the `contracts/target` build of the zkmoney-card repo, branch
 * c5-coord. Replace the files when a contract changes.
 */
export function vaultArtifact(): ContractArtifact {
  return loadContractArtifact(vault as never)
}

/** The Credit Pocket artifact. The Vault pays card credit through it. */
export function pocketArtifact(): ContractArtifact {
  return loadContractArtifact(pocket as never)
}

/** The CardRegistry artifact. Each user Vault call reads the registry in private. */
export function registryArtifact(): ContractArtifact {
  return loadContractArtifact(registry as never)
}
