// The Program Registry of the card program (zkmoney-card `contracts/program_registry`). The Vault's `withdraw` reads
// the co-signer key from it in a private call, so the wallet's PXE needs the contract. Debug symbols are stripped.
import { type ContractArtifact, loadContractArtifact, type NoirCompiledContract } from "@aztec-labs/aztec.js/abi"
import ProgramRegistryArtifactJson from "./artifact/program_registry-ProgramRegistry.json" with { type: "json" }

export const ProgramRegistryContractArtifact: ContractArtifact = loadContractArtifact(
  ProgramRegistryArtifactJson as unknown as NoirCompiledContract,
)
