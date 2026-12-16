// The card contract artifacts. They load on first use, so the wallet's main bundle carries none of them (NFR 39).
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"

export type CardArtifacts = {
  vault: ContractArtifact
  pca: ContractArtifact
  registry: ContractArtifact
}

let cached: Promise<CardArtifacts> | undefined

async function load(): Promise<CardArtifacts> {
  const [vault, pca, registry] = await Promise.all([
    import("./artifacts/vault-Vault.json", { with: { type: "json" } }),
    import("./artifacts/partner_collateral-PartnerCollateral.json", { with: { type: "json" } }),
    import("./artifacts/card_registry-CardRegistry.json", { with: { type: "json" } }),
  ])
  return {
    vault: loadContractArtifact(vault.default as never),
    pca: loadContractArtifact(pca.default as never),
    registry: loadContractArtifact(registry.default as never),
  }
}

/** The Vault, Partner Collateral and card registry artifacts, parsed once. */
export function loadCardArtifacts(): Promise<CardArtifacts> {
  cached ??= load().catch((error: unknown) => {
    cached = undefined
    throw error
  })
  return cached
}
