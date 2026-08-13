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
 * What a deploy observed about the code it deployed. Both are derived from the same artifact, so they
 * travel together: `artifactHash` detects drift, and `classId` is what a wallet verifies an instance
 * against — an address recorded without one cannot be published to a client.
 */
export interface DeployedCode {
  artifactHash?: string
  classId?: string
}

/**
 * Persist one contract's deploy result. Written per contract so a crashed run keeps whatever
 * already deployed. A record that arrives with no artifact hash stays drift-blind until a
 * `--force` redeploy, since only a real deploy stamps one.
 */
export function saveDeploymentProgress(
  contractName: string,
  address: string,
  code: DeployedCode | undefined,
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
    artifactHash: "",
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
  const existingClassIds =
    existingRecord.classIdByNetwork && typeof existingRecord.classIdByNetwork === "object"
      ? (existingRecord.classIdByNetwork as Record<string, string>)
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
    ...(code?.artifactHash
      ? {
          artifactHash: code.artifactHash,
          artifactHashByNetwork: {
            ...existingArtifactHashes,
            [options.network]: code.artifactHash,
          },
        }
      : {}),
    // Network-scoped for the same reason the artifact hash is: one network can be a code version
    // ahead of another, and a class id from the wrong network describes the wrong code.
    ...(code?.classId
      ? {
          classId: code.classId,
          classIdByNetwork: { ...existingClassIds, [options.network]: code.classId },
        }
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

/**
 * Persist a class-only contract: a class with no canonical instance, so there is no address to
 * record and none may be invented. Paylinks are deployed per link and alphaAccount per user, so the
 * class id is the only fact a wallet can verify against — and until this existed, the deploy computed
 * it, printed it, and threw it away, leaving the ledger with no row at all for three contracts a
 * valid profile needs.
 *
 * The class id is a pure function of the artifact, so unlike an instance deploy there is no on-chain
 * step to confirm: the evidence is that the artifact this build compiled hashes to this id.
 */
export function saveClassOnlyProgress(
  contractName: string,
  classId: string,
  options: DeployOptions,
  artifactHash?: string,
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

  registry[options.version] ??= {}
  const existingEntry = (registry[options.version][contractName] ?? {}) as Record<string, unknown>
  const existingClassIds =
    existingEntry.classIdByNetwork && typeof existingEntry.classIdByNetwork === "object"
      ? (existingEntry.classIdByNetwork as Record<string, string>)
      : {}
  const existingArtifactHashes =
    existingEntry.artifactHashByNetwork && typeof existingEntry.artifactHashByNetwork === "object"
      ? (existingEntry.artifactHashByNetwork as Record<string, string>)
      : {}

  registry[options.version][contractName] = {
    ...existingEntry,
    classId,
    classIdByNetwork: { ...existingClassIds, [options.network]: classId },
    ...(artifactHash
      ? {
          artifactHash,
          artifactHashByNetwork: { ...existingArtifactHashes, [options.network]: artifactHash },
        }
      : {}),
  } as ContractInfoByVersion[string][string]

  writeFileSync(registryPath, JSON.stringify(registry, null, 2))
  console.log(`   📝 Saved ${contractName} class id to registry`)
  checkpointRegistryToS3(registryPath, options.version)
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
    // A legacy record has only the flat hash, which may be another network's. Honoring it keeps
    // drift detection alive there; that network gets its own stamp on its next real deploy.
    return entry?.artifactHashByNetwork?.[options.network] || entry?.artifactHash || undefined
  } catch {
    return undefined
  }
}

/** The class id recorded for this network at the last real deploy. */
export function getSavedClassId(contractName: string, options: DeployOptions): string | undefined {
  const registryPath = options.registryPath || DEFAULT_REGISTRY_PATH
  try {
    if (!existsSync(registryPath)) return undefined
    const registry = JSON.parse(readFileSync(registryPath, "utf8")) as ContractInfoByVersion
    const entry = registry[options.version]?.[contractName] as
      | { classId?: string; classIdByNetwork?: Partial<Record<NetworkType, string>> }
      | undefined
    // Unlike the artifact hash, a legacy flat value is NOT honored across networks: publishing
    // another network's class id would tell a wallet to verify against code this network never ran.
    return entry?.classIdByNetwork?.[options.network] || undefined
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
