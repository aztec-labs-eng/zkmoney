// Canonical config-registry document: the single root config for every deployed
// environment. Broader than the retired address-registry — it carries service
// endpoints, network identity, per-profile L2 contract addresses, and a
// REFERENCE to oxide's env-registry manifest (never a copy of its values;
// OxideEnvRegistryClient stays the authority for the portal/enclave tuple).
//
// This package is a dependency-free leaf so the mobile app, backend services,
// and the system dashboard can all consume it without pulling @aztec/* or AWS
// weight. Validation is hand-rolled in the same style as @obsidion/core/oxide.
//
// Readers are tolerant (unknown fields ignored — additive evolution needs no
// schema bump); the publisher validates strictly before deploying. Breaking
// restructures bump CONFIG_SCHEMA_VERSION and publish under a new URL path
// (see pointerUrl/snapshotUrl), so pinned readers never see a shape they
// cannot parse.

export const CONFIG_SCHEMA_VERSION = "1"

/** URL path segment breaking schema changes publish under (`/v1/prod.json`). */
export const CONFIG_SCHEMA_PATH = `v${CONFIG_SCHEMA_VERSION}`

/** Human label for the L1 chain, matching the relayer's networkName vocabulary. */
export type L1NetworkName = "mainnet" | "sepolia" | "anvil"

/** Human label for the Aztec L2 network instance a profile is bound to. */
export type L2NetworkName = "mainnet" | "testnet" | "staging" | "devnet" | "sandbox"

export const L1_NETWORK_NAMES: readonly L1NetworkName[] = ["mainnet", "sepolia", "anvil"]
export const L2_NETWORK_NAMES: readonly L2NetworkName[] = [
  "mainnet",
  "testnet",
  "staging",
  "devnet",
  "sandbox",
]

/**
 * Reference to oxide's hosted env-registry manifest. Structurally identical to
 * @obsidion/core's OxideEnvProfile so a profile's `oxide` field can be handed
 * straight to resolveOxideEnvProfile / OxideEnvRegistryClient.
 */
export interface OxideManifestRef {
  /** URL of oxide's `<env>.json` manifest (env-registry schema v2). */
  manifestUrl: string
  /** Pinned key inside the manifest's `versions` map, e.g. `v4`. Never "latest". */
  version: string
  /** Full 40-char deploy sha for the boot-time drift WARN. Optional. */
  expectedGitSha?: string
}

/** One deployed L2 contract. `artifactHash` is empty until known. */
export interface L2ContractEntry {
  address: string
  artifactHash?: string
}

/**
 * A profile is a self-contained deployment context: one Aztec L2 network
 * binding plus everything obsidion deploys against it. Profile keys are
 * opaque, stable names ("v4", "v5-pilot"); consumers pin a key.
 */
export interface ConfigProfile {
  /** Which Aztec L2 network instance this profile runs on. */
  l2Network: L2NetworkName
  /** Aztec node RPC endpoint for this profile's L2 reads. */
  aztecNodeUrl: string
  /**
   * Oxide env-registry reference, or null for profiles with no oxide
   * deployment. Oxide-owned values (portal, l2Token, enclave triple) are
   * resolved from that manifest at runtime — never duplicated here.
   */
  oxide: OxideManifestRef | null
  /** Contracts catalog version the l2Contracts entries belong to (e.g. "0.0.2"). */
  contractsVersion: string
  /** Obsidion-deployed L2 contracts by name (adminAccount, obsidionFPC, ...). */
  l2Contracts: Record<string, L2ContractEntry>
  /** Obsidion-owned L1 contracts by name (factory, paymaster, ...). */
  l1Contracts: Record<string, string>
}

/** Publish metadata stamped by the config service, absent from entry sources. */
export interface ConfigPublishMeta {
  schemaVersion: typeof CONFIG_SCHEMA_VERSION
  /** Monotonic per-env publish counter — rollback/replay protection. */
  sequence: number
  /** ISO-8601 UTC timestamp of the publish. */
  publishedAt: string
}

/**
 * The entry a human (or deploy pipeline) maintains per environment. The config
 * service stamps publish metadata onto it to produce a ConfigDocument.
 */
export interface ConfigEntry {
  /** Environment name this doc describes (dev | staging | prod | ...). */
  env: string
  /** L1 chain identity. One doc = one L1 chain, by invariant. */
  l1: { chainId: string; network: L1NetworkName }
  /** Env-wide service endpoints by name (fees, accountService, emailRegistry, ...). */
  services: Record<string, string>
  /** Deployment contexts by opaque profile key. */
  profiles: Record<string, ConfigProfile>
}

/** The published document: entry + publish metadata. */
export type ConfigDocument = ConfigEntry & ConfigPublishMeta

/** Validation failure — the payload is not a well-formed config document. */
export class ConfigValidationError extends Error {}

const L1_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const L2_ADDRESS = /^0x[0-9a-fA-F]{64}$/
const GIT_SHA = /^[0-9a-f]{40}$/
const NAME_KEY = /^[a-z][a-zA-Z0-9-]{0,63}$/
const CHAIN_ID = /^[0-9]+$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function fail(field: string, got: unknown): never {
  throw new ConfigValidationError(
    `config registry: ${field} is missing or malformed (got ${JSON.stringify(got)})`,
  )
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value === "") fail(field, value)
  return value
}

function requirePattern(value: unknown, pattern: RegExp, field: string): string {
  if (typeof value !== "string" || !pattern.test(value)) fail(field, value)
  return value
}

function requireUrl(value: unknown, field: string): string {
  const raw = requireString(value, field)
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    fail(field, value)
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") fail(field, value)
  return raw
}

function requireOneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    fail(field, value)
  }
  return value as T
}

function parseOxideRef(value: unknown, field: string): OxideManifestRef | null {
  if (value === null) return null
  if (!isRecord(value)) fail(field, value)
  const ref: OxideManifestRef = {
    manifestUrl: requireUrl(value.manifestUrl, `${field}.manifestUrl`),
    version: requirePattern(value.version, NAME_KEY, `${field}.version`),
  }
  if (value.expectedGitSha !== undefined) {
    ref.expectedGitSha = requirePattern(value.expectedGitSha, GIT_SHA, `${field}.expectedGitSha`)
  }
  return ref
}

function parseL2Contracts(value: unknown, field: string): Record<string, L2ContractEntry> {
  if (!isRecord(value)) fail(field, value)
  const out: Record<string, L2ContractEntry> = {}
  for (const [name, raw] of Object.entries(value)) {
    requirePattern(name, NAME_KEY, `${field} key "${name}"`)
    if (!isRecord(raw)) fail(`${field}.${name}`, raw)
    const entry: L2ContractEntry = {
      address: requirePattern(raw.address, L2_ADDRESS, `${field}.${name}.address`),
    }
    if (raw.artifactHash !== undefined && raw.artifactHash !== "") {
      entry.artifactHash = requirePattern(raw.artifactHash, L2_ADDRESS, `${field}.${name}.artifactHash`)
    }
    out[name] = entry
  }
  return out
}

function parseL1Contracts(value: unknown, field: string): Record<string, string> {
  if (!isRecord(value)) fail(field, value)
  const out: Record<string, string> = {}
  for (const [name, raw] of Object.entries(value)) {
    requirePattern(name, NAME_KEY, `${field} key "${name}"`)
    out[name] = requirePattern(raw, L1_ADDRESS, `${field}.${name}`)
  }
  return out
}

function parseServices(value: unknown, field: string): Record<string, string> {
  if (!isRecord(value)) fail(field, value)
  const out: Record<string, string> = {}
  for (const [name, raw] of Object.entries(value)) {
    requirePattern(name, NAME_KEY, `${field} key "${name}"`)
    out[name] = requireUrl(raw, `${field}.${name}`)
  }
  return out
}

function parseProfile(value: unknown, field: string): ConfigProfile {
  if (!isRecord(value)) fail(field, value)
  return {
    l2Network: requireOneOf(value.l2Network, L2_NETWORK_NAMES, `${field}.l2Network`),
    aztecNodeUrl: requireUrl(value.aztecNodeUrl, `${field}.aztecNodeUrl`),
    oxide: parseOxideRef(value.oxide, `${field}.oxide`),
    contractsVersion: requireString(value.contractsVersion, `${field}.contractsVersion`),
    l2Contracts: parseL2Contracts(value.l2Contracts, `${field}.l2Contracts`),
    l1Contracts: parseL1Contracts(value.l1Contracts, `${field}.l1Contracts`),
  }
}

/** Validate an entry source (no publish metadata). Unknown fields are ignored. */
export function parseConfigEntry(input: unknown): ConfigEntry {
  if (!isRecord(input)) fail("document", input)
  if (!isRecord(input.l1)) fail("l1", input.l1)
  const profilesRaw = input.profiles
  if (!isRecord(profilesRaw) || Object.keys(profilesRaw).length === 0) fail("profiles", profilesRaw)
  const profiles: Record<string, ConfigProfile> = {}
  for (const [key, raw] of Object.entries(profilesRaw)) {
    requirePattern(key, NAME_KEY, `profiles key "${key}"`)
    profiles[key] = parseProfile(raw, `profiles.${key}`)
  }
  return {
    env: requirePattern(input.env, NAME_KEY, "env"),
    l1: {
      chainId: requirePattern(input.l1.chainId, CHAIN_ID, "l1.chainId"),
      network: requireOneOf(input.l1.network, L1_NETWORK_NAMES, "l1.network"),
    },
    services: parseServices(input.services, "services"),
    profiles,
  }
}

/** Validate a published document (entry + publish metadata). */
export function parseConfigDocument(input: unknown): ConfigDocument {
  if (!isRecord(input)) fail("document", input)
  if (input.schemaVersion !== CONFIG_SCHEMA_VERSION) fail("schemaVersion", input.schemaVersion)
  const sequence = input.sequence
  if (typeof sequence !== "number" || !Number.isSafeInteger(sequence) || sequence < 1) {
    fail("sequence", sequence)
  }
  const publishedAt = requireString(input.publishedAt, "publishedAt")
  if (Number.isNaN(Date.parse(publishedAt))) fail("publishedAt", publishedAt)
  return {
    ...parseConfigEntry(input),
    schemaVersion: CONFIG_SCHEMA_VERSION,
    sequence,
    publishedAt,
  }
}

/**
 * URL layout. One document per (schema major, env); profiles live inside the
 * document so a single fetch hydrates everything atomically.
 *
 *   pointer  (mutable, short cache):   {base}/v1/{env}.json
 *   snapshot (immutable, long cache):  {base}/v1/{env}/{sequence}.json
 */
export function pointerUrl(baseUrl: string, env: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/${CONFIG_SCHEMA_PATH}/${env}.json`
}

export function snapshotUrl(baseUrl: string, env: string, sequence: number): string {
  return `${baseUrl.replace(/\/+$/, "")}/${CONFIG_SCHEMA_PATH}/${env}/${sequence}.json`
}

/** Relative object keys for publishers (S3 keys / file paths under the bucket root). */
export function pointerKey(env: string): string {
  return `${CONFIG_SCHEMA_PATH}/${env}.json`
}

export function snapshotKey(env: string, sequence: number): string {
  return `${CONFIG_SCHEMA_PATH}/${env}/${sequence}.json`
}
