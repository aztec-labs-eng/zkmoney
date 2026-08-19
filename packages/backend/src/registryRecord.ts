/**
 * Write helpers for the deployed-contracts.json registry record — the address ledger backend
 * services and clients read (served via address-registry / S3). The deploy's idempotency does NOT
 * read this file: addresses are deterministic and inventoried on-chain, so the record is pure
 * output. One exception: the mainnet L1 OxideAccountFactory deploys via plain CREATE (no
 * deterministic address), so `resolveRecordedMainnetFactory` below reads the record as the
 * deploy's idempotency input — that surface fails closed on a corrupt or malformed file instead
 * of recreating it. Kept dependency-free so the deploy script and its tests both consume it
 * without the heavy @aztec deploy imports.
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

const L1_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const ZERO_L1_ADDRESS = `0x${"0".repeat(40)}`

function asRecord(value: unknown, label: string, registryPath: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} in ${registryPath} is not an object`)
  }
  return value as Record<string, unknown>
}

/** Strict read for the l1Addresses surface: this record is idempotency input on mainnet, so a
 * corrupt or malformed file must stop the caller — never be swallowed and recreated. */
function readRegistryStrict(registryPath: string): Record<string, unknown> {
  return asRecord(JSON.parse(readFileSync(registryPath, "utf8")), "registry root", registryPath)
}

/** `container.l1Addresses[network]`, validated as objects when present; undefined when absent. */
function l1Block(
  container: Record<string, unknown>,
  network: string,
  label: string,
  registryPath: string,
): Record<string, unknown> | undefined {
  if (container.l1Addresses === undefined) return undefined
  const l1 = asRecord(container.l1Addresses, `${label}.l1Addresses`, registryPath)
  if (l1[network] === undefined) return undefined
  return asRecord(l1[network], `${label}.l1Addresses.${network}`, registryPath)
}

/**
 * Record the L1 OxideAccountFactory under top-level `l1Addresses.<network>.factory`, preserving
 * sibling keys and other networks. The recorded value is authoritative once written: anything but
 * an absent or identical value is rejected (replacement starts with removing the key by hand).
 */
export function saveL1FactoryAddress(factory: string, options: DeployOptions): void {
  const registryPath = options.registryPath || DEFAULT_REGISTRY_PATH
  if (!L1_ADDRESS.test(factory) || factory.toLowerCase() === ZERO_L1_ADDRESS) {
    throw new Error(`refusing to record implausible factory address "${factory}"`)
  }
  const registry = readRegistryStrict(registryPath)
  const block = l1Block(registry, options.network, "registry", registryPath) ?? {}

  const existing = block.factory
  if (existing !== undefined) {
    if (
      typeof existing === "string" &&
      existing !== "" &&
      existing.toLowerCase() === factory.toLowerCase()
    ) {
      return // already recorded; keep the existing spelling
    }
    throw new Error(
      `l1Addresses.${options.network}.factory is already ${JSON.stringify(existing)} — refusing ` +
        `to replace it with ${factory}; remove the key first if replacement is deliberate`,
    )
  }

  registry.l1Addresses = {
    ...(registry.l1Addresses as Record<string, unknown> | undefined),
    [options.network]: { ...block, factory },
  }
  writeFileSync(registryPath, JSON.stringify(registry, null, 2))
  console.log(`   📝 Saved l1Addresses.${options.network}.factory to registry`)
  checkpointRegistryToS3(registryPath, options.version)
}

/**
 * The recorded mainnet factory — the address ClaimFPC binds and onboarding initCode targets.
 * Fails closed on everything except a cleanly missing key: `""` is the record's own not-deployed
 * placeholder (never a deploy trigger), a zero or malformed value is corruption, and a versioned
 * `registry[version].l1Addresses.mainnet` block must agree with the top-level one — runtime
 * readers prefer the versioned block, so silent divergence would split the consumers.
 */
export function resolveRecordedMainnetFactory(
  registryPath: string,
  version: string,
): string | undefined {
  const registry = readRegistryStrict(registryPath)
  const top = l1Block(registry, "mainnet", "registry", registryPath)
  const factory = top?.factory
  if (factory !== undefined && typeof factory !== "string") {
    throw new Error(`l1Addresses.mainnet.factory in ${registryPath} is not a string`)
  }

  const slot = registry[version]
  const versioned =
    slot === undefined
      ? undefined
      : l1Block(
          asRecord(slot, `registry["${version}"]`, registryPath),
          "mainnet",
          `registry["${version}"]`,
          registryPath,
        )
  if (versioned !== undefined) {
    const shadow = versioned.factory
    if (
      typeof shadow !== "string" ||
      typeof factory !== "string" ||
      shadow.toLowerCase() !== factory.toLowerCase()
    ) {
      throw new Error(
        `registry["${version}"].l1Addresses.mainnet shadows the top-level factory in ` +
          `${registryPath} (runtime readers prefer the versioned block) — reconcile the two ` +
          `before deploying`,
      )
    }
  }

  if (factory === undefined) return undefined
  if (!L1_ADDRESS.test(factory) || factory.toLowerCase() === ZERO_L1_ADDRESS) {
    throw new Error(
      `l1Addresses.mainnet.factory in ${registryPath} is ${JSON.stringify(factory)} — not a ` +
        `usable L1 address. Restore the recorded value (account-service SSM or the published ` +
        `registry); only a fully removed key means "no factory deployed yet".`,
    )
  }
  return factory
}
