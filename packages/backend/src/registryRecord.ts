/**
 * Write helpers for the deployed-contracts.json registry record — the address ledger backend
 * services and clients read (served via address-registry / S3). The deploy's idempotency does NOT
 * read this file: addresses are deterministic and inventoried on-chain, so the record is pure
 * output. Kept dependency-free so the deploy script and its tests both consume it without the
 * heavy @aztec deploy imports.
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { isNetworkScoped } from "@obsidion/core/constants"
import type { DeployOptions, ContractInfoByVersion } from "./deploy.types.js"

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

/** Persist one contract's deploy result, merging over the other networks' entries. */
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
  const existingRecord = existingEntry as unknown as Record<string, unknown>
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

/**
 * Move the current claimFpc record for this network into `retired[network]` before a redeploy
 * replaces it. Called from the deploy output hook only. Deduped by address, so an unchanged
 * rerun is a no-op; readers must also drop retired entries equal to the live address
 * (crash-after-retire leaves one behind).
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
