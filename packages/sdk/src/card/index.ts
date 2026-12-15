// The card core: no React, no copy. A front imports it lazily through `@obsidion/sdk/card`.
export * from "./core/index.js"
export { pocketArtifact, registryArtifact, vaultArtifact } from "./artifacts/vaultArtifact.js"
