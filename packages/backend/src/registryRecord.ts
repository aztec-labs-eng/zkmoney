/**
 * Write helpers for the deployed-contracts.json registry record — the address ledger backend
 * services and clients read (served via address-registry / S3). The deploy's idempotency does NOT
 * read this file: addresses are deterministic and inventoried on-chain, so the record is pure
 * output. Kept dependency-free so the deploy script and its tests both consume it without the
 * heavy @aztec deploy imports.
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { Network, isNetworkScoped } from "@obsidion/core/constants"
import type { DeployOptions, ContractInfoByVersion } from "./deploy.types.js"

export const DEFAULT_REGISTRY_PATH = "./address-registry/deployed-contracts.json"

/**
 * Sandbox addresses never reach the tracked ledger. Each machine's deploy signs with its own
 * locally generated ADMIN_SECRET_KEY, so the deterministic addresses it derives are deterministic
 * per developer, not per repo — committing them churns the file for everyone else. They go to this
 * gitignored sibling instead, which address-registry merges over the ledger when serving.
 */
export const SANDBOX_REGISTRY_PATH = "./address-registry/deployed-contracts.sandbox.json"

export function registryPathForNetwork(network: string): string {
  return network === Network.SANDBOX ? SANDBOX_REGISTRY_PATH : DEFAULT_REGISTRY_PATH
}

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
 * Stamp the network's L1 account factory into the ledger. The rest of the `l1Addresses` block is
 * hand-maintained (oxide-owned addresses reached via their manifest), but the factory is ours and
 * has a live source of truth (SSM, seeded by the factory deploy workflow) — recording it in the
 * same run that binds ClaimFPC to it keeps the published registry in lockstep with the pin.
 * Written to both slots ContractService reads: the versioned one first, the legacy top-level
 * fallback beside it.
 */
export function saveL1AccountFactory(factory: string, options: DeployOptions): void {
  const registryPath = options.registryPath || registryPathForNetwork(options.network)

  let registry: ContractInfoByVersion = {}
  try {
    if (existsSync(registryPath)) {
      registry = JSON.parse(readFileSync(registryPath, "utf8"))
    }
  } catch {
    console.warn(`Could not read existing registry, creating new one`)
  }

  const stamp = (root: Record<string, unknown>) => {
    const block = (root.l1Addresses ??= {}) as Record<string, Record<string, string>>
    const slot = (block[options.network] ??= {})
    slot.factory = factory
  }
  stamp((registry[options.version] ??= {}) as unknown as Record<string, unknown>)
  stamp(registry as unknown as Record<string, unknown>)

  writeFileSync(registryPath, JSON.stringify(registry, null, 2))
  console.log(`   📝 Saved l1Addresses.${options.network}.factory to registry`)
  checkpointRegistryToS3(registryPath, options.version)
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
  const registryPath = options.registryPath || registryPathForNetwork(options.network)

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
