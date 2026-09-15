import { fetchConfigProfile, resolveVersion } from "@obsidion/config-client"
import { MAINNET_ENS_DOMAIN, Network } from "@obsidion/core/constants"
import { extractPinnedOxideEnvTuple, pinnedEntryPolicy } from "@obsidion/core/oxide"

import { requireCanonicalDomain } from "./names.js"

const MANIFEST_TIMEOUT_MS = 15_000

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key]?.trim()
  if (!value) throw new Error(`name-ops configuration is missing ${key}`)
  return value
}

function configuredNetwork(env: NodeJS.ProcessEnv): Network {
  const value = required(env, "NETWORK")
  if (value !== Network.TESTNET && value !== Network.MAINNET) {
    throw new Error("name-ops NETWORK must be testnet or mainnet")
  }
  return value
}

export async function resolveNameDomain(env: NodeJS.ProcessEnv): Promise<string> {
  const profileUrl = required(env, "CONFIG_PROFILE_URL")
  const expectedProfileId = required(env, "CONFIG_EXPECTED_PROFILE_ID")
  const network = configuredNetwork(env)
  const profile = await fetchConfigProfile(profileUrl)

  if (profile.profileId !== expectedProfileId || profile.network !== network) {
    throw new Error("name-ops profile identity does not match its deployment")
  }

  const { version } = resolveVersion(profile)
  const response = await fetch(version.oxide.manifestUrl, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(MANIFEST_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error("name-ops could not fetch the oxide manifest")

  const manifest: unknown = await response.json()
  const { tuple } = extractPinnedOxideEnvTuple(
    manifest,
    { portal: version.oxide.portal },
    pinnedEntryPolicy({ network, expectedGitSha: version.oxide.expectedGitSha }),
  )

  if (!tuple.chainId || BigInt(tuple.chainId) !== BigInt(profile.shared.l1ChainId)) {
    throw new Error("name-ops profile and oxide manifest chain ids disagree")
  }

  const domain = network === Network.MAINNET ? MAINNET_ENS_DOMAIN : tuple.ensDomain?.trim()
  if (!domain) throw new Error("name-ops deployment has no ENS domain")
  return requireCanonicalDomain(domain)
}
