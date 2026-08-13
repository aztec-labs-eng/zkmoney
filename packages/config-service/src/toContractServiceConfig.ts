import { Network } from "@obsidion/core/constants"
import type {
  ContractServiceConfig,
  ContractServiceConfigEntry,
  ContractName,
} from "@obsidion/core/types"
import { type ConfigProfile, type ProfileNetwork, isL2ContractEntry } from "./schema.js"
import { ConfigProfileError, resolveVersion } from "./client.js"

/**
 * Profile → ContractService config. Every translation between the two vocabularies lives here, so
 * a consumer never maps by hand and a rename is a one-file change.
 */

const NETWORKS: Record<ProfileNetwork, Network> = {
  sandbox: Network.SANDBOX,
  testnet: Network.TESTNET,
  mainnet: Network.MAINNET,
}

/**
 * Profile contract keys that differ from their ContractName. Keys absent here pass through when
 * they name a contract; anything the wallet has no ContractName for — `adminAccount`, or a key a
 * later schema adds — is dropped, and stays reachable on the raw profile for whoever wants it.
 */
const CONTRACT_KEYS: Record<string, ContractName> = {
  alphaAccount: "obsidionAccountAlpha" as ContractName,
}

const KNOWN: ReadonlySet<string> = new Set<string>([
  "assertedToken",
  "oidcKeyRegistry",
  "sponsorFPC",
  "fpcContract",
  "fpcUSDContract",
  "fpcEURContract",
  "obsidionFPC",
  "claimFpc",
  "obsidionAccountAlpha",
  "obsidionAccountAlphaTest",
  "paylinkEmail",
  "paylinkDirect",
  "passwordFPC",
])

function toContractName(profileKey: string): ContractName | undefined {
  const mapped = CONTRACT_KEYS[profileKey]
  if (mapped) return mapped
  return KNOWN.has(profileKey) ? (profileKey as ContractName) : undefined
}

export function toContractServiceConfig(
  profile: ConfigProfile,
  versionIdOverride?: string,
): ContractServiceConfig {
  const { versionId, version } = resolveVersion(profile, versionIdOverride)

  // The schema's document rule enforces this, but `contracts` infers as a generic record, so a
  // hand-built profile could still reach here without it — bind defensively, never assume.
  const factory = version.contracts.accountFactory
  if (!factory || isL2ContractEntry(factory)) {
    throw new ConfigProfileError(
      "INVALID_PROFILE",
      `version "${versionId}" has no L1 accountFactory entry to map`,
    )
  }

  const contracts: Partial<Record<ContractName, ContractServiceConfigEntry>> = {}
  for (const [key, entry] of Object.entries(version.contracts)) {
    const name = toContractName(key)
    if (!name) continue
    // An L1 entry has no class to verify — only L2 entries land in the snapshot's map.
    if (!isL2ContractEntry(entry)) continue
    contracts[name] = {
      ...(entry.address === undefined ? {} : { address: entry.address }),
      classId: entry.classId,
      ...(entry.meta === undefined ? {} : { meta: entry.meta }),
    }
  }

  return {
    network: NETWORKS[profile.network],
    contracts,
    l1: { factory: factory.address },
    // `stack` is the profile's name for the manifest key OxideEnvProfile calls `version`.
    oxide: {
      manifestUrl: version.oxide.manifestUrl,
      version: version.oxide.stack,
      ...(version.oxide.expectedGitSha === undefined
        ? {}
        : { expectedGitSha: version.oxide.expectedGitSha }),
    },
  }
}
