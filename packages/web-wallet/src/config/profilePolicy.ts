import { assertProfileUrlShape, type ResolvedWalletProfile } from "@obsidion/config-client"
import { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvProfile } from "@obsidion/core/types"

const NETWORKS: Record<string, Network> = {
  sandbox: Network.SANDBOX,
  testnet: Network.TESTNET,
  mainnet: Network.MAINNET,
}

export function parseNetwork(raw: string | undefined): Network {
  const key = raw ?? "sandbox"
  const network = NETWORKS[key]
  if (network === undefined) {
    throw new WalletError(
      "config.invalid",
      `Unknown VITE_NETWORK "${key}" (expected sandbox|testnet|mainnet)`,
    )
  }
  return network
}

export function assertHostProfileUrl(url: string, network: Network): void {
  if (network === Network.SANDBOX) return
  try {
    assertProfileUrlShape(url)
  } catch (error) {
    throw new WalletError(
      "config.invalid",
      "The configuration URL set in zk.money Desktop is refused",
      { cause: error },
    )
  }
}

type PolicyInput = Pick<ResolvedWalletProfile, "profile" | "versionId" | "snapshot">

const EPHEMERAL_MANIFEST = /\/(dev|sandbox)(\.v\d+)?\.json([?#]|$)/

export function assertProfilePolicy(boot: PolicyInput, network: Network): OxideEnvProfile {
  const { profileId } = boot.profile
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
