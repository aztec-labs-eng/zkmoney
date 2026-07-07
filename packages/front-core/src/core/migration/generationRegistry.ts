// Generation detection — which rollup generation is canonical RIGHT NOW, and
// which frozen generations still hold funds worth migrating. Canonicity is
// runtime-derived from the node's rollupVersion (a single binary spans the
// cutover, so the manifest's static `status` is a hint, never the truth).
//
// Trust split: a frozen generation's portal + L1 asset pin the exit verifier
// and the reclaim target, so consumers must take them from the on-chain
// registry (or chain-verify any fetched value) — this module only reports
// WHICH generations are in play. Node RPC only; no contract calls.

import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { GENERATIONS } from "@obsidion/core/constants"
import type { GenerationManifestEntry } from "@obsidion/core/types"

export interface GenerationDetection {
  /** The node's reported on-chain rollup version. */
  onChainVersion: number
  /** Manifest entry matching the on-chain version; null = this build doesn't support it. */
  canonical: GenerationManifestEntry | null
  /** Frozen generations (≠ canonical) whose local store still holds state. */
  migratable: GenerationManifestEntry[]
  /** True when the on-chain version matches no embedded generation. */
  unsupported: boolean
}

export interface DetectGenerationsOptions {
  /** Canonical node RPC URL (the endpoint the app is configured against). */
  nodeUrl: string
  /**
   * Probe: does this generation's local store hold funds/state for the acting
   * account? Platform-supplied (mobile checks its per-generation SQLite store).
   */
  hasLocalState: (generation: GenerationManifestEntry) => Promise<boolean>
  /** Manifest override for tests; defaults to the build's GENERATIONS. */
  generations?: readonly GenerationManifestEntry[]
  /** Node-info fetch override for tests; defaults to a real node client. */
  getRollupVersion?: (nodeUrl: string) => Promise<number>
}

async function fetchRollupVersion(nodeUrl: string): Promise<number> {
  const node = createAztecNodeClient(nodeUrl)
  const info = await node.getNodeInfo()
  return Number(info.rollupVersion)
}

/**
 * Resolve the canonical generation from the chain and the migratable frozen
 * set from local state. Runs at launch and on re-check; a canonical flip
 * between calls is the cutover signal (the caller re-inits onto the new
 * generation's stack).
 */
export async function detectGenerations(
  options: DetectGenerationsOptions,
): Promise<GenerationDetection> {
  const generations = options.generations ?? GENERATIONS
  const getVersion = options.getRollupVersion ?? fetchRollupVersion

  const onChainVersion = await getVersion(options.nodeUrl)
  const canonical = generations.find((g) => g.version === onChainVersion) ?? null

  const frozen = generations.filter((g) => g.version !== onChainVersion)
  const migratable: GenerationManifestEntry[] = []
  for (const gen of frozen) {
    // Probe failures mean "unknown", not "migratable" — never surface a
    // migration CTA off a probe error.
    try {
      if (await options.hasLocalState(gen)) migratable.push(gen)
    } catch {
      /* skip */
    }
  }

  return { onChainVersion, canonical, migratable, unsupported: canonical === null }
}

/** Store-name prefix for a generation×network PXE store. */
export function generationStorePrefix(version: number, networkName: string): string {
  return `v${version}_${networkName}`
}

/**
 * The manifest's canonical entry — the boot-time default generation. Offline
 * boot can't block on node detection, so stores open under this version;
 * `detectGenerations` is the runtime truth and a flip re-inits.
 */
export function manifestCanonicalVersion(
  generations: readonly GenerationManifestEntry[] = GENERATIONS,
): number {
  const canonical = generations.find((g) => g.status === "canonical")
  if (!canonical) throw new Error("GENERATIONS manifest has no canonical entry")
  return canonical.version
}
