/**
 * The web wallet's own rules for a resolved profile, kept pure and Node-safe: the boot path applies
 * them, and the build plugin applies the same ones before baking a snapshot, so a document the
 * wallet would refuse at boot cannot be baked. Nothing here may import browser or sdk code.
 */

import type { ResolvedWalletProfile } from "@obsidion/config-client"
import { Network, OXIDE_VERSION_ALLOWLIST } from "@obsidion/core/constants"
import type { OxideEnvProfile } from "@obsidion/core/types"

const NETWORKS: Record<string, Network> = {
  sandbox: Network.SANDBOX,
  testnet: Network.TESTNET,
  mainnet: Network.MAINNET,
}

/** Fail fast on unknown values — a typo'd network must never fall through to a default. */
export function parseNetwork(raw: string | undefined): Network {
  const key = raw ?? "sandbox"
  const network = NETWORKS[key]
  if (network === undefined) {
    throw new Error(`Unknown VITE_NETWORK "${key}" (expected sandbox|testnet|mainnet)`)
  }
  return network
}

type PolicyInput = Pick<ResolvedWalletProfile, "profile" | "versionId" | "snapshot">

/**
 * The version's oxide pointer, held to the release-guard invariants mobile also applies: present,
 * a parity-verified stream, no dev/sandbox manifest on a durable network, a pinned mainnet cut.
 * Returns a copy of the pointer so callers seed one object.
 */
export function assertProfilePolicy(boot: PolicyInput, network: Network): OxideEnvProfile {
  const { profileId } = boot.profile
  // No pointer means no token, portal or tag resolution — refuse rather than boot without one.
  const oxide = boot.snapshot.oxide
  if (!oxide) {
    throw new Error(`profile "${profileId}" version "${boot.versionId}" has no oxide pointer`)
  }
  if (network === Network.MAINNET && !oxide.expectedGitSha) {
    throw new Error(
      `profile "${profileId}" resolves a mainnet oxide pointer with no expectedGitSha` +
        " — the manifest gate would degrade to schema-only and accept a different deploy cut.",
    )
  }
  if (!OXIDE_VERSION_ALLOWLIST.includes(oxide.version)) {
    throw new Error(
      `profile "${profileId}" version "${boot.versionId}" pins oxide stream ` +
        `"${oxide.version}", which is not parity-verified (${OXIDE_VERSION_ALLOWLIST.join(", ")}) — ` +
        "its deployed bytecode would not match this build's class ids.",
    )
  }
  const ephemeralManifest =
    oxide.manifestUrl.includes("dev.json") || oxide.manifestUrl.includes("sandbox.json")
  if (network !== Network.SANDBOX && ephemeralManifest) {
    throw new Error(
      `profile "${profileId}" resolves the oxide manifest to ${oxide.manifestUrl} — ` +
        "a dev or local manifest must not serve a durable network.",
    )
  }
  return { ...oxide }
}
