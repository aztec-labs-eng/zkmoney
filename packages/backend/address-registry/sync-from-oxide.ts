import { readFileSync, writeFileSync, renameSync, rmSync } from "fs"
import { pathToFileURL } from "url"
import { CONTRACT_SERVICE_VERSION, Network } from "@obsidion/core/constants"
// The aztec-free leaf validator. Used ONLY as the mainnet preflight (strict prod
// schema + fatal same-sha gitSha) — the narrow extractOxideAddresses below still
// does the address lift. core is a leaf, so this drags no @aztec/* into the tsx run.
import { extractOxideEnvTuple } from "@obsidion/core/oxide"

// Pull oxide's per-version contract addresses into the served
// deployed-contracts.json — the DEMOTED role of this script.
//
// ── SCHEDULED FOR DELETION (post-merge cleanup) ─────────────────────────────
// Every live consumer now reads oxide-owned values from the manifest directly:
// mobile, bridge-relayer, and everything behind ContractService go through
// OxideEnvRegistryClient, and web-faucet/api/registry.ts does its own one-GET
// manifest read. The ONLY things keeping this script alive are:
//   1. Transition compat — services/builds deployed from pre-overlay code
//      still read the served registry slots. Hard blocker: do not delete
//      until the dev tier is redeployed from the overlay branch and the
//      alpha merge has shipped everywhere.
//   2. Registry-tier freshness of the runtime fallback chain
//      (live manifest → cached tuple → registry values). Soft: this tier only
//      fires on fresh-install + manifest-down + no-cache; we accept it going
//      stale. Do NOT set up a cron for this script — it isn't worth one.
// Once (1) clears, delete this script, its test, and the `sync` package.json
// entry. No sync run is needed in the meantime unless oxide rotates the token
// while old code is still deployed.
// ────────────────────────────────────────────────────────────────────────────
//
// Live consumers (mobile, bridge-relayer, and everything that reads addresses
// through ContractService) get oxide-owned values at runtime from the manifest
// directly, via OxideEnvRegistryClient in @obsidion/contracts — including the
// enclave URL, which this script therefore no longer writes (and actively
// removes if a pre-demotion file still carries an `enclave` section).
//
// oxide publishes an env-registry manifest (schema v2 or v3) at
// OXIDE_ENV_REGISTRY_URL. `versions.<vN>.current` is the live per-version
// tuple; the deployment-wide `token` lives in a top-level `shared` block
// (sibling of `versions`). The fields lifted here are:
//   { "schemaVersion": "2" | "3",
//     "shared": { "token" },
//     "versions": { "v4": { "current": { portal, l2Token, ... } } } }
// `token` is sourced `shared ?? current` (the `current` fallback covers
// `staging.json`'s flat layout); `portal` / `l2Token` stay per-version `current`.
//
// The CANONICAL manifest validation lives in
// packages/contracts/src/services/OxideEnvRegistryClient.ts (whole tuple).
// This file keeps a deliberately narrower three-value extractor — importing
// the contracts barrel would drag @aztec/* runtime deps into this tsx-run
// script. A shared fixture (contracts/test/oxide/fixtures/manifest.json) is
// asserted by BOTH test suites so the two extractors cannot silently diverge.
//
// This patches ONLY the oxide-owned fields of a pinned version into the target
// network slot (default testnet; SYNC_TARGET_NETWORK=mainnet targets mainnet).
// obsidion stays authoritative over its served file: factory, the FPCs, paylink,
// oidcKeyRegistry, etc. are never touched. The write is atomic and fail-closed —
// on any malformed/missing input nothing is written, so the last-good file keeps
// serving.
//
// Manual run (transition window only — see the deletion banner above):
//   OXIDE_ENV_REGISTRY_URL=https://.../testnet.json OXIDE_VERSION=v4 pnpm sync
// Mainnet writes real-money addresses, so they require a gitSha input and pass a
// strict prod-schema + same-sha preflight before any write:
//   SYNC_TARGET_NETWORK=mainnet OXIDE_EXPECTED_GIT_SHA=<sha> \
//     OXIDE_ENV_REGISTRY_URL=https://.../prod.json OXIDE_VERSION=v4 pnpm sync

/** Default network slot oxide values map into; override via SYNC_TARGET_NETWORK. */
export const DEFAULT_TARGET_NETWORK: Network = Network.TESTNET

/** Resolve the target slot from SYNC_TARGET_NETWORK: absent → testnet; unknown → throw (fail closed). */
export function resolveTargetNetwork(raw: string | undefined): Network {
  if (!raw) return DEFAULT_TARGET_NETWORK
  if ((Object.values(Network) as string[]).includes(raw)) return raw as Network
  throw new Error(
    `SYNC_TARGET_NETWORK="${raw}" is not a valid network (expected ${Object.values(Network).join(", ")})`,
  )
}

/** Oxide-owned values lifted from a single env-registry version's `current` tuple. */
export interface OxideAddresses {
  /** L1 ERC-20 token address (`l1Addresses.<target>.token`). */
  token: string
  /** L1 TEE portal address (`l1Addresses.<target>.portal`). */
  portal: string
  /** L2 asserted-token address (`assertedToken.address.<target>`). */
  l2Token: string
}

export interface SyncOptions {
  /** URL of oxide's `<env>.json` env-registry manifest. */
  registryUrl: string
  /** Pinned env-registry version key to map in, e.g. `v4`. Never "latest". */
  version: string
  /** Path to the deployed-contracts.json file to patch. */
  registryPath: string
  /** Contract-version key holding assertedToken (defaults to CONTRACT_SERVICE_VERSION). */
  contractVersion?: string
  /** Network slot to patch (default testnet). Mainnet triggers the strict preflight. */
  targetNetwork?: Network
  /** Required for a mainnet sync: the manifest `gitSha` must equal this (same-sha parity). */
  expectedGitSha?: string
  /** Abort the fetch after this many ms so a hung registry can't stall a deploy (default 15000). */
  timeoutMs?: number
  /** Injectable fetch for testing; defaults to the global fetch. */
  fetchImpl?: typeof fetch
}

const DEFAULT_FETCH_TIMEOUT_MS = 15_000

// L1 (EVM) addresses are 20 bytes; L2 (Aztec field) addresses are 32 bytes.
const L1_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const L2_ADDRESS = /^0x[0-9a-fA-F]{64}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function requireAddress(value: unknown, pattern: RegExp, field: string): string {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new Error(`oxide env registry: ${field} is missing or not a well-formed 0x address (got ${JSON.stringify(value)})`)
  }
  return value
}

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value)
    return protocol === "https:" || protocol === "http:"
  } catch {
    return false
  }
}

/**
 * Validate an oxide env-registry manifest and lift the oxide-owned ADDRESS
 * values for a single pinned version. Throws on any structural or format
 * problem so callers can fail closed. Narrower than the canonical runtime
 * validation in OxideEnvRegistryClient (see header) — extra tuple fields
 * (enclaveUrl, pcr0, timestamp, …) are tolerated and ignored here.
 */
export function extractOxideAddresses(manifest: unknown, version: string): OxideAddresses {
  if (!isRecord(manifest)) {
    throw new Error("oxide env registry: manifest is not an object")
  }
  if (manifest.schemaVersion !== "2" && manifest.schemaVersion !== "3") {
    throw new Error(`oxide env registry: unsupported schemaVersion ${JSON.stringify(manifest.schemaVersion)} (expected "2" or "3")`)
  }
  if (!isRecord(manifest.versions)) {
    throw new Error("oxide env registry: missing versions map")
  }
  const versionBlock = manifest.versions[version]
  if (!isRecord(versionBlock)) {
    throw new Error(`oxide env registry: no entry for version ${JSON.stringify(version)}`)
  }
  if (!isRecord(versionBlock.current)) {
    throw new Error(`oxide env registry: versions.${version}.current is missing`)
  }
  const current = versionBlock.current
  // `token` moved to the top-level `shared` block in `dev.json`; `staging.json`
  // still carries it flat in `current`. Source it `shared ?? current`.
  // `portal` / `l2Token` are per-version and stay in `current`.
  const shared: Record<string, unknown> = isRecord(manifest.shared) ? manifest.shared : {}
  return {
    token: requireAddress(shared.token ?? current.token, L1_ADDRESS, "token"),
    portal: requireAddress(current.portal, L1_ADDRESS, "portal"),
    l2Token: requireAddress(current.l2Token, L2_ADDRESS, "l2Token"),
  }
}

/**
 * Return a new deployed-contracts object with the oxide-owned address fields
 * patched into the target network slot. Pure — the input is never mutated.
 * Throws if the contract-address slots are absent so a malformed last-good
 * file fails closed rather than being silently restructured. Any top-level
 * `enclave` section (written by the pre-demotion version of this script) is
 * DELETED entirely: the served file carries no enclave data — the runtime
 * resolves the enclave URL from the manifest, and a stale served URL would
 * point at a dead enclave forever.
 */
export function applyOxideAddresses(
  deployed: Record<string, unknown>,
  oxide: OxideAddresses,
  contractVersion: string = CONTRACT_SERVICE_VERSION,
  network: string = DEFAULT_TARGET_NETWORK,
): Record<string, unknown> {
  const versionBlock = deployed[contractVersion]
  if (!isRecord(versionBlock)) {
    throw new Error(`deployed-contracts.json: missing "${contractVersion}" version block`)
  }
  const l1Addresses = deployed.l1Addresses
  if (!isRecord(l1Addresses) || !isRecord(l1Addresses[network])) {
    throw new Error(`deployed-contracts.json: missing l1Addresses.${network}`)
  }

  const patchContractAddress = (name: string, value: string): Record<string, unknown> => {
    const entry = versionBlock[name]
    if (!isRecord(entry) || !isRecord(entry.address)) {
      throw new Error(`deployed-contracts.json: missing ${contractVersion}.${name}.address`)
    }
    return {
      ...entry,
      address: { ...entry.address, [network]: value },
    }
  }

  // Strip the legacy enclave block (all network slots) — see docblock.
  const { enclave: _staleEnclave, ...rest } = deployed

  return {
    ...rest,
    [contractVersion]: {
      ...versionBlock,
      assertedToken: patchContractAddress("assertedToken", oxide.l2Token),
    },
    l1Addresses: {
      ...l1Addresses,
      [network]: {
        ...(l1Addresses[network] as Record<string, unknown>),
        token: oxide.token,
        portal: oxide.portal,
      },
    },
  }
}

/**
 * Fetch oxide's env registry, patch the pinned version's oxide-owned values into
 * deployed-contracts.json, and write the result atomically (temp file + rename).
 * On any failure nothing is written and the error propagates, leaving the
 * last-good file in place. Returns the values that were applied.
 */
export async function syncFromOxide(opts: SyncOptions): Promise<OxideAddresses> {
  const targetNetwork = opts.targetNetwork ?? DEFAULT_TARGET_NETWORK
  const fetchImpl = opts.fetchImpl ?? fetch
  const res = await fetchImpl(opts.registryUrl, {
    signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS),
  })
  if (!res.ok) {
    throw new Error(`oxide env registry: fetch ${opts.registryUrl} returned HTTP ${res.status}`)
  }
  const manifest: unknown = await res.json()

  // Mainnet writes real-money addresses: run the canonical strict validator
  // (full prod schema + fatal same-sha gitSha) BEFORE lifting any value, so a
  // gitSha-mismatched or partial manifest fails closed with nothing written.
  if (targetNetwork === Network.MAINNET) {
    if (!opts.expectedGitSha) {
      throw new Error("mainnet sync requires OXIDE_EXPECTED_GIT_SHA (same-sha parity)")
    }
    extractOxideEnvTuple(manifest, opts.version, {
      requireProdSchema: true,
      expectedGitSha: opts.expectedGitSha,
    })
  }

  const oxide = extractOxideAddresses(manifest, opts.version)

  const current: unknown = JSON.parse(readFileSync(opts.registryPath, "utf8"))
  if (!isRecord(current)) {
    throw new Error(`deployed-contracts.json: ${opts.registryPath} is not a JSON object`)
  }
  const next = applyOxideAddresses(current, oxide, opts.contractVersion, targetNetwork)

  // Write to a same-directory temp then rename so the swap is atomic on one
  // filesystem; clean up the temp if the rename never lands (fail closed).
  const tmpPath = `${opts.registryPath}.${process.pid}.tmp`
  try {
    writeFileSync(tmpPath, `${JSON.stringify(next, null, 2)}\n`)
    renameSync(tmpPath, opts.registryPath)
  } catch (error) {
    rmSync(tmpPath, { force: true })
    throw error
  }
  return oxide
}

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) {
    throw new Error(`missing required env var ${name}`)
  }
  return value
}

function requireHttpUrl(name: string): string {
  const value = requireEnv(name)
  if (!isHttpUrl(value)) {
    throw new Error(`${name} must be an http(s) URL: ${JSON.stringify(value)}`)
  }
  return value
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function main(): Promise<void> {
  const registryPath = process.env.DEPLOYED_CONTRACTS_PATH ?? "deployed-contracts.json"
  try {
    const targetNetwork = resolveTargetNetwork(process.env.SYNC_TARGET_NETWORK)
    const oxide = await syncFromOxide({
      registryUrl: requireHttpUrl("OXIDE_ENV_REGISTRY_URL"),
      version: requireEnv("OXIDE_VERSION"),
      registryPath,
      targetNetwork,
      expectedGitSha: process.env.OXIDE_EXPECTED_GIT_SHA,
    })
    console.log(`[sync-from-oxide] patched ${registryPath} (${targetNetwork})`)
    console.log(`  l1 token:    ${oxide.token}`)
    console.log(`  l1 portal:   ${oxide.portal}`)
    console.log(`  l2 token:    ${oxide.l2Token}`)
  } catch (error) {
    console.error(`[sync-from-oxide] aborted; ${registryPath} left unchanged: ${getErrorMessage(error)}`)
    process.exit(1)
  }
}

// Run only when executed directly, not when imported by tests.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main()
}
