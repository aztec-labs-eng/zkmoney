// Contract artifacts
export * from "./artifacts/index.js"

// The gas a ClaimFPC `refuel` declares, read from its artifact's `#[abi(fpc_refuel_gas)]` global
export * from "./claimFpcGas.js"

// ContractService — the services barrel re-exports @obsidion/core/types and
// /constants for backward compatibility, so Network, ContractName,
// DEFAULT_CONTRACTS, etc. all stay reachable through
// @obsidion/contracts.
export * from "./services/index.js"
