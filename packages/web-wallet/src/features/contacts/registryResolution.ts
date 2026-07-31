/**
 * Binds the web app's L1 config (chain, RPC, pinned manifest profile) to front-core's shared
 * Registry tag resolution. Two call modes: debounced type-ahead reads the process-cached manifest
 * tuple (no fetch per keystroke); the commit path (add-contact confirm, handshake verifyTag)
 * refetches the manifest so a rotation between resolution and commit never persists a stale record.
 */

import { type PublicClient, createPublicClient } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  resolveTagViaRegistry as resolveViaFrontCore,
  TagValidationError,
  type RegistryTagResolution,
} from "@obsidion/front-core"

import { getConfig, l1Transport, type WebWalletConfig } from "../../config/env"
import { getOxideTuple } from "../../config/oxideTuple"

function resolutionOpts(config: WebWalletConfig, tuple?: OxideEnvTuple) {
  return {
    publicClient: createPublicClient({
      chain: config.l1Chain,
      transport: l1Transport(config),
    }) as PublicClient,
    manifestUrl: config.oxideProfile.manifestUrl,
    version: config.oxideProfile.version,
    network: config.network,
    chainId: config.l1ChainId,
    expectedGitSha: config.oxideProfile.expectedGitSha,
    tuple,
  }
}

/** Type-ahead resolution over the cached manifest tuple. */
export async function resolveTagViaRegistry(tag: string): Promise<RegistryTagResolution> {
  const config = getConfig()
  return resolveViaFrontCore(tag, resolutionOpts(config, await getOxideTuple(config)))
}

/** Commit-time resolution: fresh manifest fetch. */
export function resolveTagForCommit(tag: string): Promise<RegistryTagResolution> {
  return resolveViaFrontCore(tag, resolutionOpts(getConfig()))
}

/**
 * scanCore's authoritative registry cross-check: registered identity, `null` for a
 * non-discoverable tag (notFound / staleRollup / invalid), throws on transport failure so the
 * handshake core fails open. Reads a fresh manifest — never the type-ahead cache.
 */
export async function verifyTag(
  tag: string,
): Promise<{ l2Address?: string; xmtpAddress?: string } | null> {
  try {
    const r = await resolveTagForCommit(tag)
    if (r.status !== "resolved") return null
    return { l2Address: r.l2Address, xmtpAddress: r.xmtpAddress ?? undefined }
  } catch (e) {
    if (e instanceof TagValidationError) return null
    throw e
  }
}
