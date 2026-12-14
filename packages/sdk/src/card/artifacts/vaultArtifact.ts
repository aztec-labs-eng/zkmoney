import { loadContractArtifact, type ContractArtifact } from "@aztec-labs/aztec.js/abi"
import registry from "./settlement_registry-SettlementRegistry.json" with { type: "json" }
import vault from "./vault-Vault.json" with { type: "json" }

/**
 * The Vault contract's artifact. `vault-Vault.json` is the `contracts/target/vault-Vault.json` build of the
 * zkmoney-card repo at commit 3dfab00b8c777aa359c04e0e4372ecda096906b7. Replace it when the Vault changes.
 */
export function vaultArtifact(): ContractArtifact {
  return loadContractArtifact(vault as never)
}

/** The SettlementRegistry artifact, from the same build. Each user Vault call reads the registry. */
export function registryArtifact(): ContractArtifact {
  return loadContractArtifact(registry as never)
}
