import { ContractRegistry, ContractVersion, Network, UpgradeableContract } from "./types.js"

/**
 *
 * Get the active version of a contract at a specific timestamp
 * @param contract The upgradeable contract
 * @param atTimestamp Unix timestamp to check (defaults to current time)
 * @returns The active contract version or null if none is active
 */
export function getActiveVersion(
  contract: UpgradeableContract,
  atTimestamp: number = Math.floor(Date.now() / 1000),
): ContractVersion | null {
  // Find the version that's effective at the given timestamp
  const activeVersions = contract.versions
    .filter((v) => v.effectiveAt <= atTimestamp)
    .sort((a, b) => b.effectiveAt - a.effectiveAt)

  return activeVersions[0] || null
}

/**
 * Get contract information (address + artifact) for a specific contract at a given time
 * @param registry The contract registry
 * @param contractName The name of the contract
 * @param network The network to get the address for
 * @param atTimestamp Unix timestamp to check (defaults to current time)
 * @returns Contract address, artifact hash, and version, or null if not found
 */
export function getContractInfo(
  registry: ContractRegistry,
  contractName: keyof ContractRegistry,
  network: Network,
  atTimestamp?: number,
): {
  address: string
  artifactHash: string
  version: string
  signingKey?: string
} | null {
  const contract = registry[contractName]
  const activeVersion = getActiveVersion(contract, atTimestamp)

  if (!activeVersion) return null

  const result = {
    address: contract.address[network],
    artifactHash: activeVersion.artifactHash,
    version: activeVersion.version,
  }

  return result
}

/**
 * Get all contract information for a specific network at a given time
 * @param registry The contract registry
 * @param network The network to get addresses for
 * @param atTimestamp Unix timestamp to check (defaults to current time)
 * @returns Object mapping contract names to their info
 */
export function getAllContractInfo(
  registry: ContractRegistry,
  network: Network,
  atTimestamp?: number,
): Record<
  keyof ContractRegistry,
  {
    address: string
    artifactHash: string
    version: string
    signingKey?: string
  }
> {
  const result = {} as Record<
    keyof ContractRegistry,
    {
      address: string
      artifactHash: string
      version: string
      signingKey?: string
    }
  >

  for (const contractName of Object.keys(registry) as Array<keyof ContractRegistry>) {
    const info = getContractInfo(registry, contractName, network, atTimestamp)
    if (info) {
      result[contractName] = info
    }
  }

  return result
}

/**
 * Verify if a client's cached artifact is up-to-date
 * @param contract The upgradeable contract
 * @param clientVersion The version the client has cached
 * @param atTimestamp Unix timestamp to check (defaults to current time)
 * @returns Verification result with update information
 */
export function verifyArtifact(
  contract: UpgradeableContract,
  clientVersion: string,
  atTimestamp: number = Math.floor(Date.now() / 1000),
): {
  upToDate: boolean // Return this if the client version matches
  currentArtifactHash?: string
  latestVersion?: string
  latestArtifactHash?: string
} {
  const activeVersion = getActiveVersion(contract, atTimestamp)

  if (!activeVersion) {
    throw new Error("No active version found for contract")
  }

  const upToDate = activeVersion.version === clientVersion

  if (upToDate) {
    return { upToDate: true }
  }

  const result = {
    upToDate,
    currentVersion: activeVersion.version,
    currentArtifactHash: activeVersion.artifactHash,
  }

  // If client is outdated, provide the latest version info
  if (!upToDate) {
    return {
      ...result,
      latestVersion: activeVersion.version,
      latestArtifactHash: activeVersion.artifactHash,
    }
  }

  return result
}

///////////////////////// Admin functions /////////////////////////

// /**
//  * Get time until next upgrade becomes effective
//  * @param contract The upgradeable contract
//  * @param fromTimestamp Unix timestamp to calculate from (defaults to current time)
//  * @returns Seconds until upgrade, or null if no scheduled upgrade
//  */
// export function getTimeUntilUpgrade(
//   contract: UpgradeableContract,
//   fromTimestamp: number = Math.floor(Date.now() / 1000),
// ): number | null {
//   const scheduledUpgrade = getScheduledUpgrade(contract)
//   if (!scheduledUpgrade) return null

//   const timeUntil = scheduledUpgrade.effectiveAt - fromTimestamp
//   return Math.max(0, timeUntil)
// }

// /**
//  * Compare two semantic versions
//  * @param v1 First version string (e.g., "0.5.0")
//  * @param v2 Second version string (e.g., "0.6.0")
//  * @returns -1 if v1 < v2, 0 if v1 === v2, 1 if v1 > v2
//  */
// export function compareVersions(v1: string, v2: string): number {
//   const parts1 = v1.split(".").map(Number)
//   const parts2 = v2.split(".").map(Number)

//   for (let i = 0; i < 3; i++) {
//     if (parts1[i] > parts2[i]) return 1
//     if (parts1[i] < parts2[i]) return -1
//   }

//   return 0
// }

// /**
//  * Check if a specific version is the currently active version for a contract
//  * @param contract The upgradeable contract
//  * @param version The version string to check (e.g., "0.5.0")
//  * @param atTimestamp Unix timestamp to check (defaults to current time)
//  * @returns True if the version is active, false otherwise
//  */
// export function isVersionActive(
//   contract: UpgradeableContract,
//   version: string,
//   atTimestamp: number = Math.floor(Date.now() / 1000),
// ): boolean {
//   const activeVersion = getActiveVersion(contract, atTimestamp)
//   return activeVersion?.version === version
// }

// /**
//  * Get the scheduled upgrade for a contract (if any)
//  * @param contract The upgradeable contract
//  * @returns The scheduled contract version or null if no upgrade is scheduled
//  */
// export function getScheduledUpgrade(contract: UpgradeableContract): ContractVersion | null {
//   return contract.versions.find((v) => v.status === "scheduled") || null
// }

// /**
//  * Get all versions of a contract
//  * @param contract The upgradeable contract
//  * @returns All contract versions sorted by effectiveAt (oldest to newest)
//  */
// export function getAllVersions(contract: UpgradeableContract): ContractVersion[] {
//   return [...contract.versions].sort((a, b) => a.effectiveAt - b.effectiveAt)
// }

// /**
//  * Get the latest version of a contract (by effectiveAt timestamp)
//  * @param contract The upgradeable contract
//  * @returns The latest contract version or null if no versions exist
//  */
// export function getLatestVersion(contract: UpgradeableContract): ContractVersion | null {
//   if (contract.versions.length === 0) return null
//   const sorted = [...contract.versions].sort((a, b) => b.effectiveAt - a.effectiveAt)
//   return sorted[0]
// }

// /**
//  * Check if a contract has a scheduled upgrade
//  * @param contract The upgradeable contract
//  * @returns True if there's a scheduled upgrade, false otherwise
//  */
// export function hasScheduledUpgrade(contract: UpgradeableContract): boolean {
//   return contract.versions.some((v) => v.status === "scheduled")
// }
