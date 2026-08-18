/**
 * Read/write helpers for the deployed-contracts.json registry record. Kept dependency-free so the
 * deploy script and its tests both consume it without the heavy @aztec/@oxide deploy imports.
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { isNetworkScoped } from "@obsidion/core/constants"
import type { DeployOptions, NetworkType, ContractInfoByVersion } from "./deploy.types.js"

export const DEFAULT_REGISTRY_PATH = "./address-registry/deployed-contracts.json"

/**
 * Checkpoint the registry to S3 after each save; gated on REGISTRY_S3_BUCKET
 * (CI only). Writes the versioned key only (latest.json flips on success) with
 * Cache-Control:no-store so CloudFront can't cache a partial. Best-effort: the
 * workflow's end-of-job persist step is the backstop.
 */
function checkpointRegistryToS3(registryPath: string, version: string): void {
  const bucket = process.env.REGISTRY_S3_BUCKET
  if (!bucket) return
  try {
    // Shell out to the AWS CLI (present on runners, same credential chain)
    // rather than adding an SDK dependency for one call.
    execFileSync(
      "aws",
      [
        "s3",
        "cp",
        registryPath,
        `s3://${bucket}/addresses/${version}.json`,
        "--content-type",
        "application/json",
        "--cache-control",
        "no-store",
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    )
    console.log(`   ☁️  Checkpointed registry to s3://${bucket}/addresses/${version}.json`)
  } catch (err) {
    console.warn(
      `   ⚠️  S3 registry checkpoint failed (continuing; end-of-job persist is the backstop): ${
        err instanceof Error ? err.message : err
      }`,
    )
  }
}

/**
 * Persist one contract's deploy result. Written per contract so a crashed run keeps whatever
 * already deployed. A record that arrives with no artifact hash stays drift-blind until a
 * `--force` redeploy, since only a real deploy stamps one.
 */
export function saveDeploymentProgress(
  contractName: string,
  address: string,
  artifactHash: string | undefined,
  options: DeployOptions,
  configHash?: string,
  metadata?: Record<string, unknown>,
): void {
  const registryPath = options.registryPath || DEFAULT_REGISTRY_PATH

  let registry: ContractInfoByVersion = {}
  try {
    if (existsSync(registryPath)) {
      registry = JSON.parse(readFileSync(registryPath, "utf8"))
    }
  } catch {
    console.warn(`Could not read existing registry, creating new one`)
  }

  if (!registry[options.version]) {
    registry[options.version] = {}
  }

  const existingEntry = registry[options.version][contractName] || {
    address: { testnet: "", mainnet: "", sandbox: "" },
  }
  const existingRecord = existingEntry as Record<string, unknown>
  const existingConfigHashes =
    existingRecord.configHash && typeof existingRecord.configHash === "object"
      ? (existingRecord.configHash as Record<string, string>)
      : {}
  const existingArtifactHashes =
    existingRecord.artifactHashByNetwork && typeof existingRecord.artifactHashByNetwork === "object"
      ? (existingRecord.artifactHashByNetwork as Record<string, string>)
      : {}
  const existingPolicyManifest =
    existingRecord.policyManifest && typeof existingRecord.policyManifest === "object"
      ? (existingRecord.policyManifest as Record<string, unknown>)
      : undefined
  const existingPolicyManifests =
    existingPolicyManifest && isNetworkScoped(existingPolicyManifest) ? existingPolicyManifest : {}
  const hasPolicyManifest = Boolean(metadata && Object.hasOwn(metadata, "policyManifest"))
  const storedMetadata = {
    ...metadata,
    ...(hasPolicyManifest
      ? {
          policyManifest: {
            ...existingPolicyManifests,
            [options.network]: metadata?.policyManifest,
          },
        }
      : {}),
  }

  registry[options.version][contractName] = {
    ...existingEntry,
    address: {
      ...(existingEntry as any).address,
      [options.network]: address,
    },
    // Stamped only by a real deploy — a skip is no evidence the live instance matches.
    ...(artifactHash
      ? { artifactHashByNetwork: { ...existingArtifactHashes, [options.network]: artifactHash } }
      : {}),
    // Only contracts with a deploy-time-immutable config carry one; omitting the key entirely
    // keeps the record shape unchanged for the rest.
    ...(configHash
      ? { configHash: { ...existingConfigHashes, [options.network]: configHash } }
      : {}),
    ...storedMetadata,
  }

  // Write locally, then checkpoint to S3 on CI so each contract is durable on save.
  writeFileSync(registryPath, JSON.stringify(registry, null, 2))
  console.log(`   📝 Saved ${contractName} to registry`)
  checkpointRegistryToS3(registryPath, options.version)
}

// NOTE: Kind of useless, config service stuff makes this was easier. Just for test.
/**
 * Move the current claimFpc record for this network into `retired[network]` before a redeploy
 * replaces it. Called from the deploy fn only (never the skip path, which would append on every
 * rerun). Deduped by address, so `--force` with an unchanged config is a no-op; readers must also
 * drop retired entries equal to the live address (crash-after-retire leaves one behind).
 */
export function retireClaimFpcGeneration(contractName: string, options: DeployOptions): void {
  const registryPath = options.registryPath || DEFAULT_REGISTRY_PATH
  if (!existsSync(registryPath)) return
  let registry: ContractInfoByVersion
  try {
    registry = JSON.parse(readFileSync(registryPath, "utf8"))
  } catch {
    return
  }
  const entry = registry[options.version]?.[contractName]
  if (!entry) return
  const record = entry as Record<string, unknown>
  const address = (record.address as Record<string, string> | undefined)?.[options.network]
  const manifests = record.policyManifest as Record<string, unknown> | undefined
  const policyManifest =
    manifests && isNetworkScoped(manifests) ? manifests[options.network] : undefined
  if (!address || !policyManifest) return

  const retired = (entry.retired ??= {})
  const list = (retired[options.network] ??= [])
  // Replace, not skip, on an address hit: the canonical-salt sandbox address recurs across fresh
  // chains with different configs, and the record being displaced is the live one.
  const existing = list.findIndex((r) => r.address.toLowerCase() === address.toLowerCase())
  if (existing >= 0) {
    if (JSON.stringify(list[existing]!.policyManifest) === JSON.stringify(policyManifest)) return
    list[existing] = { address, policyManifest }
  } else {
    list.push({ address, policyManifest })
  }
  writeFileSync(registryPath, JSON.stringify(registry, null, 2))
  console.log(`   📝 Retired ${contractName} ${address} on ${options.network}`)
}

/** The config fingerprint recorded at the last deploy, or undefined if the record predates it. */
export function getSavedConfigHash(
  contractName: string,
  options: DeployOptions,
): string | undefined {
  const registryPath = options.registryPath || DEFAULT_REGISTRY_PATH
  try {
    if (!existsSync(registryPath)) return undefined
    const registry = JSON.parse(readFileSync(registryPath, "utf8")) as ContractInfoByVersion
    const entry = registry[options.version]?.[contractName] as
      | { configHash?: string | Partial<Record<NetworkType, string>> }
      | undefined
    return typeof entry?.configHash === "string"
      ? entry.configHash
      : entry?.configHash?.[options.network]
  } catch {
    return undefined
  }
}

export function getSavedArtifactHash(
  contractName: string,
  options: DeployOptions,
): string | undefined {
  const registryPath = options.registryPath || DEFAULT_REGISTRY_PATH

  try {
    if (!existsSync(registryPath)) {
      return undefined
    }

    const registry = JSON.parse(readFileSync(registryPath, "utf8")) as ContractInfoByVersion
    const entry = registry[options.version]?.[contractName] as
      | { artifactHash?: string; artifactHashByNetwork?: Partial<Record<NetworkType, string>> }
      | undefined
    // This network's stamp only. A legacy record carries just the flat hash, which belongs to
    // whichever network deployed last — honoring it can match this network's live instance against
    // another chain's deployment and SKIP a redeploy the artifact actually needs. Absent reads as
    // drift, so a legacy record redeploys once and earns its own stamp, which is the safe
    // direction and completes the migration on its own.
    return entry?.artifactHashByNetwork?.[options.network] || undefined
  } catch {
    return undefined
  }
}

export function savedMetadataMatches(
  contractName: string,
  options: DeployOptions,
  metadata: Record<string, unknown>,
): boolean {
  const registryPath = options.registryPath || DEFAULT_REGISTRY_PATH
  try {
    if (!existsSync(registryPath)) return false
    const registry = JSON.parse(readFileSync(registryPath, "utf8")) as ContractInfoByVersion
    const entry = registry[options.version]?.[contractName] as Record<string, unknown> | undefined
    return Boolean(
      entry &&
        Object.entries(metadata).every(([key, value]) => {
          const savedValue =
            key === "policyManifest" && entry[key] && typeof entry[key] === "object"
              ? (entry[key] as Record<string, unknown>)[options.network]
              : entry[key]
          return JSON.stringify(savedValue) === JSON.stringify(value)
        }),
    )
  } catch {
    return false
  }
}
