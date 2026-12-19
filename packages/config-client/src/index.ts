// The config contract every consumer shares: the profile schema, the fetch/resolve client, the
// mapping into the ContractService snapshot, and the wallet fronts' boot sequence and policy for a
// profile. The service that SERVES these documents lives in
// packages/backend/config-service and imports this package like any other consumer.
export * from "./schema.js"
export * from "./client.js"
export * from "./toContractServiceConfig.js"
export * from "./walletProfile.js"
export * from "./walletProfilePolicy.js"
export * from "./artifactManifest.js"
export * from "./features/index.js"
