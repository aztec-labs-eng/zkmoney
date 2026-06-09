import { readFileSync, writeFileSync, renameSync, rmSync } from "fs"
import { pathToFileURL } from "url"
import { CONTRACT_SERVICE_VERSION } from "@obsidion/core/constants"

// Pull oxide's per-version contract addresses + enclave endpoint into the served
// deployed-contracts.json.
//
// oxide publishes an env-registry manifest (schema v2) at OXIDE_ENV_REGISTRY_URL.
// `versions.<vN>.current` is the live tuple; the fields lifted here are:
//   { "schemaVersion": "2",
//     "versions": { "v4": { "current": { portal, token, l2Token, enclaveUrl } } } }
//
// This patches ONLY the oxide-owned fields of a pinned version into the testnet
// slot. obsidion stays authoritative over its served file: factory, the FPCs,
// paylink, emailRegistry, etc. are never touched. The write is atomic and
// fail-closed — on any malformed/missing input nothing is written, so the
// last-good file keeps serving.
//
// Run it before the registry box's rsync deploy, or on a cron on the box:
//   OXIDE_ENV_REGISTRY_URL=https://.../testnet.json OXIDE_VERSION=v4 pnpm sync

/** The network slot oxide values are mapped into. */
export const TARGET_NETWORK = "testnet"

/** Oxide-owned values lifted from a single env-registry version's `current` tuple. */
export interface OxideAddresses {
  /** L1 ERC-20 token address (`l1Addresses.testnet.token`). */
  token: string
  /** L1 TEE portal address (`l1Addresses.testnet.portal`). */
  portal: string
  /** L2 asserted-token address (`{assertedToken,USDC}.address.testnet`). */
  l2Token: string
  /** Public TEE proxy /rpc endpoint for this version's enclave (`enclave.testnet.url`). */
  enclaveUrl: string
}

export interface SyncOptions {
  /** URL of oxide's `<env>.json` env-registry manifest. */
  registryUrl: string
  /** Pinned env-registry version key to map in, e.g. `v4`. Never "latest". */
  version: string
  /** Path to the deployed-contracts.json file to patch. */
  registryPath: string
  /** Contract-version key holding assertedToken/USDC (defaults to CONTRACT_SERVICE_VERSION). */
  contractVersion?: string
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

function requireHttpUrlValue(value: unknown, field: string): string {
  if (typeof value !== "string" || !isHttpUrl(value)) {
    throw new Error(`oxide env registry: ${field} is missing or not a well-formed http(s) URL (got ${JSON.stringify(value)})`)
  }
  return value
}

/**
 * Validate an oxide env-registry manifest and lift the oxide-owned values for a
 * single pinned version. Throws on any structural or format problem so callers
 * can fail closed.
 */
export function extractOxideAddresses(manifest: unknown, version: string): OxideAddresses {
  if (!isRecord(manifest)) {
    throw new Error("oxide env registry: manifest is not an object")
  }
  if (manifest.schemaVersion !== "2") {
    throw new Error(`oxide env registry: unsupported schemaVersion ${JSON.stringify(manifest.schemaVersion)} (expected "2")`)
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
  return {
    token: requireAddress(current.token, L1_ADDRESS, "token"),
    portal: requireAddress(current.portal, L1_ADDRESS, "portal"),
    l2Token: requireAddress(current.l2Token, L2_ADDRESS, "l2Token"),
    enclaveUrl: requireHttpUrlValue(current.enclaveUrl, "enclaveUrl"),
  }
}

/**
 * Return a new deployed-contracts object with the oxide-owned fields patched into
 * the target network slot: the four contract addresses plus the enclave endpoint
 * (`enclave.<network>.url`). Pure — the input is never mutated. Throws if the
 * contract-address slots are absent so a malformed last-good file fails closed
 * rather than being silently restructured. The `enclave` section is created if
 * absent, since it is new and may not exist in an older last-good file yet.
 */
export function applyOxideAddresses(
  deployed: Record<string, unknown>,
  oxide: OxideAddresses,
  contractVersion: string = CONTRACT_SERVICE_VERSION,
  network: string = TARGET_NETWORK,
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

  const enclave = isRecord(deployed.enclave) ? deployed.enclave : {}
  const enclaveNetwork = isRecord(enclave[network]) ? (enclave[network] as Record<string, unknown>) : {}

  return {
    ...deployed,
    [contractVersion]: {
      ...versionBlock,
      assertedToken: patchContractAddress("assertedToken", oxide.l2Token),
      USDC: patchContractAddress("USDC", oxide.l2Token),
    },
    l1Addresses: {
      ...l1Addresses,
      [network]: {
        ...(l1Addresses[network] as Record<string, unknown>),
        token: oxide.token,
        portal: oxide.portal,
      },
    },
    enclave: {
      ...enclave,
      [network]: { ...enclaveNetwork, url: oxide.enclaveUrl },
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
  const fetchImpl = opts.fetchImpl ?? fetch
  const res = await fetchImpl(opts.registryUrl, {
    signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS),
  })
  if (!res.ok) {
    throw new Error(`oxide env registry: fetch ${opts.registryUrl} returned HTTP ${res.status}`)
  }
  const manifest: unknown = await res.json()
  const oxide = extractOxideAddresses(manifest, opts.version)

  const current: unknown = JSON.parse(readFileSync(opts.registryPath, "utf8"))
  if (!isRecord(current)) {
    throw new Error(`deployed-contracts.json: ${opts.registryPath} is not a JSON object`)
  }
  const next = applyOxideAddresses(current, oxide, opts.contractVersion)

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
    const oxide = await syncFromOxide({
      registryUrl: requireHttpUrl("OXIDE_ENV_REGISTRY_URL"),
      version: requireEnv("OXIDE_VERSION"),
      registryPath,
    })
    console.log(`[sync-from-oxide] patched ${registryPath} (${TARGET_NETWORK})`)
    console.log(`  l1 token:    ${oxide.token}`)
    console.log(`  l1 portal:   ${oxide.portal}`)
    console.log(`  l2 token:    ${oxide.l2Token}`)
    console.log(`  enclave url: ${oxide.enclaveUrl}`)
  } catch (error) {
    console.error(`[sync-from-oxide] aborted; ${registryPath} left unchanged: ${getErrorMessage(error)}`)
    process.exit(1)
  }
}

// Run only when executed directly, not when imported by tests.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main()
}
