import {
  loadWalletFeatures,
  type Features,
  type LoadWalletFeaturesInput,
} from "@obsidion/config-client"

/**
 * The features every flow reads, by the web wallet's rule: the served document, else the copy
 * baked into the page's build when the store is unreachable, else none.
 */
export async function readFeatures(
  input: LoadWalletFeaturesInput,
  log: { warn(message: string): void },
): Promise<Features> {
  const { features, issue, rejected, bootedFromBaked } = await loadWalletFeatures(input)
  if (issue) {
    const fallback = bootedFromBaked
      ? "unreachable; the build's copy stands in"
      : "not read; every feature is off"
    log.warn(`features document ${fallback} (${issue.code}: ${issue.message})`)
  }
  for (const { id, reason } of rejected) log.warn(`feature "${id}" is off: ${reason}`)
  return features
}
