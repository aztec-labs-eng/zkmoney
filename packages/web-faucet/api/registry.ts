// Resolves the live L1 token address straight from oxide's hosted env-registry
// manifest — the same source, pin, and validator the wallet runtime consumes.
// The manifest URL + pinned version come from `OXIDE_ENV_PROFILES` and the
// tuple is validated by `extractOxideEnvTuple`, both from the aztec-free leaf
// `@obsidion/core` — so the faucet auto-tracks oxide rotations and the staging
// cutover with no mirrored constant to drift. No cache — one HTTPS GET per mint.

import { OXIDE_ENV_PROFILES, Network } from "@obsidion/core/constants"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"

const PROFILE = OXIDE_ENV_PROFILES[Network.TESTNET]

export async function resolveTokenAddress(): Promise<`0x${string}`> {
  if (!PROFILE) {
    throw new Error("oxide env profile missing for testnet")
  }

  const response = await fetch(PROFILE.manifestUrl)
  if (!response.ok) {
    throw new Error(`oxide manifest fetch failed: HTTP ${response.status}`)
  }

  let manifest: unknown
  try {
    manifest = await response.json()
  } catch {
    throw new Error("oxide manifest returned malformed JSON")
  }

  const { tuple } = extractOxideEnvTuple(manifest, PROFILE.version)
  return tuple.token.toLowerCase() as `0x${string}`
}
