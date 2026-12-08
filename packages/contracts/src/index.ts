// Contract artifacts
export * from "./artifacts/index.js"

// ClaimFPC's overhead gas, read from its artifact's `#[abi(fpc_gas)]` global
export * from "./claimFpcGas.js"

// ContractService — the services barrel re-exports @zkmoney/core/types and
// /constants for backward compatibility, so Network, ContractName,
// DEFAULT_CONTRACTS, etc. all stay reachable through
// @zkmoney/contracts.
export * from "./services/index.js"
