// Contract artifacts
export * from "./artifacts/index.js"

// ContractService — the services barrel re-exports @obsidion/core/types and
// /constants for backward compatibility, so ADDRESS_REGISTRY_URL,
// ARTIFACT_REGISTRY_URL, Network, ContractName, FPCPaymentType,
// DEFAULT_CONTRACTS, etc. all stay reachable through @obsidion/contracts.
export * from "./services/index.js"
