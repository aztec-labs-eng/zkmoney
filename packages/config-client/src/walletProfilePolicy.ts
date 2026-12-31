// A wallet front's own rules for a resolved profile. Each front applies them at boot, and the web
// wallet's build applies the same ones before it bakes a snapshot, so a document a wallet would
// refuse at boot cannot be baked.

import { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvProfile } from "@obsidion/core/types"
import type { ResolvedWalletProfile } from "./walletProfile.js"

/** Fail fast on unknown values — a typo'd network must never fall through to a default. */
export function parseNetwork(raw: string | undefined): Network {
  const key = raw ?? "sandbox"
  const network = Object.values(Network).find((known) => known === key)
  if (network === undefined) {
    throw new WalletError(
      "config.invalid",
      `Unknown VITE_NETWORK "${key}" (expected sandbox|testnet|mainnet)`,
    )
  }
  return network
}

type PolicyInput = Pick<ResolvedWalletProfile, "profile" | "versionId" | "snapshot">

const EPHEMERAL_MANIFEST = /\/(dev|sandbox)(\.v\d+)?\.json([?#]|$)/

/**
 * The version's oxide pointer, held to the release-guard invariants: present,
 * no dev/sandbox manifest on a durable network, a pinned mainnet cut. Returns a copy of the
 * pointer so callers seed one object.
 */
export function assertProfilePolicy(boot: PolicyInput, network: Network): OxideEnvProfile {
  const { profileId } = boot.profile
  // No pointer means no token, portal or tag resolution — refuse rather than boot without one.
  const oxide = boot.snapshot.oxide
  if (!oxide) {
    throw new WalletError(
      "config.invalid",
      `profile "${profileId}" version "${boot.versionId}" has no oxide pointer`,
    )
  }
  if (network === Network.MAINNET && !oxide.expectedGitSha) {
    throw new WalletError(
      "config.invalid",
      `profile "${profileId}" resolves a mainnet oxide pointer with no expectedGitSha` +
        " — the manifest gate would degrade to schema-only and accept a different deploy cut.",
    )
  }
  if (network !== Network.SANDBOX && EPHEMERAL_MANIFEST.test(oxide.manifestUrl)) {
    throw new WalletError(
      "config.invalid",
      `profile "${profileId}" resolves the oxide manifest to ${oxide.manifestUrl} — ` +
        "a dev or local manifest must not serve a durable network.",
    )
  }
  return { ...oxide }
}
