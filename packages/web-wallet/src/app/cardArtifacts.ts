/**
 * The card contracts' artifacts, fetched the first time the card tab needs a Vault. They are large
 * (several megabytes), so the build does not bundle them: `VITE_CARD_ARTIFACTS_URL` names the folder
 * that holds `vault-Vault.json`, `pca-PartnerCollateral.json` and `key_registry-KeyRegistry.json`.
 */
import { loadContractArtifact, type NoirCompiledContract } from "@aztec-labs/aztec.js/abi"
import type { CardArtifactSource } from "@obsidion/wallet-features/flows/card/openCard"

const DEFAULT_FOLDER = "/card-artifacts"

export function cardArtifactSource(
  folder: string | undefined = import.meta.env.VITE_CARD_ARTIFACTS_URL,
  load: typeof fetch = (...args) => fetch(...args),
): CardArtifactSource {
  const base = (folder || DEFAULT_FOLDER).replace(/\/$/, "")
  const read = async (name: string) => {
    const res = await load(`${base}/${name}.json`)
    if (!res.ok) return undefined
    return loadContractArtifact((await res.json()) as NoirCompiledContract)
  }
  return async () => {
    const [vault, pca, registry] = await Promise.all([
      read("vault-Vault"),
      read("pca-PartnerCollateral"),
      read("key_registry-KeyRegistry"),
    ])
    return vault && pca && registry ? { vault, pca, registry } : undefined
  }
}
