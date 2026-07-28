// Pure validation + extraction for oxide's hosted env-registry manifest
// (schema v2). Lives in the leaf package so every consumer shares ONE
// canonical validator with zero `@aztec/*` runtime weight:
//   - `@obsidion/contracts` OxideEnvRegistryClient (the runtime tuple client)
//   - the address-registry `sync-from-oxide` patcher
//   - the standalone web-faucet Vercel function
//
// The manifest's `versions.<pinned>.current` block carries the ATOMIC tuple:
// attestation couples `enclaveUrl` ↔ `portal` ↔ `pcr0` (the enclave is verified
// against the on-chain portal binding), so consumers must never mix that triple
// across tuples or sources, and it is read ONLY from `current` — `history[]`
// entries point at dead enclaves within hours. Schema v2's `dev.json`
// additionally relocated the deployment-wide `token` / `certManager` /
// `nitroValidator` into a top-level `shared` block (sibling of `versions`);
// those three are sourced `shared ?? current` (the `current` fallback covers
// `staging.json`'s flat layout) and are safe to take from `shared` within the
// same manifest fetch because they are not part of the enclave↔portal↔pcr0
// attestation triple.

import { OXIDE_ENV_PROFILES, type Network } from "../constants/index.js"
import type { OxideEnvProfile, OxideEnvTuple, OxideManifestPin } from "../types/index.js"

/**
 * Storage key for the per-account XMTP binding in the OxideAccount KV store
 * (`setData` / `getData`, key-indexed `DataChanged`). Precomputed
 * `keccak256(utf8("OBSIDION_XMTP_BINDING"))` — core is the leaf layer and must
 * not pull a hashing dependency, so the digest is pinned here as a literal and
 * recomputed from the preimage by an sdk test (`xmtpBinding.unit.test.ts`) to
 * guard against drift. The slot is version-free; the envelope VALUE carries the
 * version byte, so bumping the envelope format never orphans the slot.
 */
export const XMTP_KV_KEY =
  "0xa2684cf36ba4706c4ba1942d74b2fc793bfe7e67efe35bbf7651f96ada8afe26" as const

// L1 (EVM) addresses are 20 bytes; L2 (Aztec field) addresses are 32 bytes.
const L1_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const L2_ADDRESS = /^0x[0-9a-fA-F]{64}$/

/** Validation failure ⇒ `manifest-incompatible` (vs network `fetch-failed`). */
export class OxideManifestValidationError extends Error {}

/**
 * Resolve which oxide env profile (if any) applies. Single source of truth
 * for the precedence, shared by ContractService and wallet-mobile's release
 * guard so the guard inspects the exact URL the runtime will fetch:
 *
 *   1. `addressRegistryURL === ""` → none, UNCONDITIONALLY. That is the
 *      deploy script's "local registry file is the source of truth" mode —
 *      an overlay there would make getContractAddress report addresses that
 *      aren't in the local registry and the deploy would skip contracts that
 *      aren't actually on-chain.
 *   2. explicit override: a profile forces it; `null` disables.
 *   3. default: `OXIDE_ENV_PROFILES[network]` — only testnet has a baked
 *      default. Sandbox and mainnet get their profile from the override arm
 *      (step 2): sandbox via the local-smoke selector, mainnet env-supplied
 *      (`EXPO_PUBLIC_OXIDE_*_MAINNET`, Design B).
 */
export function resolveOxideEnvProfile(
  network: Network | undefined,
  override: OxideEnvProfile | null | undefined,
  addressRegistryURL: string,
): OxideEnvProfile | null {
  if (addressRegistryURL === "") return null
  if (override === null) return null
  if (override) return override
  if (!network) return null
  return OXIDE_ENV_PROFILES[network] ?? null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function requirePattern(value: unknown, pattern: RegExp, field: string): string {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new OxideManifestValidationError(
      `oxide env registry: ${field} is missing or malformed (got ${JSON.stringify(value)})`,
    )
  }
  return value
}

/** True for `0x0`, `0x00…0` — any all-zero hex string. */
export function isAllZeroHex(value: string): boolean {
  return /^0x0+$/i.test(value)
}

/** L1 address that is well-formed AND not the zero address (a zero address is truthy). */
export function requireNonZeroL1Address(value: unknown, field: string): string {
  const v = requirePattern(value, L1_ADDRESS, field)
  if (isAllZeroHex(v)) throw new OxideManifestValidationError(`oxide env registry: ${field} is the zero address`)
  return v
}

/** L2 address that is well-formed AND not the zero address. */
export function requireNonZeroL2Address(value: unknown, field: string): string {
  const v = requirePattern(value, L2_ADDRESS, field)
  if (isAllZeroHex(v)) throw new OxideManifestValidationError(`oxide env registry: ${field} is the zero address`)
  return v
}

function requireHttpUrl(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new OxideManifestValidationError(`oxide env registry: ${field} is not a string`)
  }
  try {
    const { protocol } = new URL(value)
    if (protocol !== "https:" && protocol !== "http:") throw new Error()
  } catch {
    throw new OxideManifestValidationError(
      `oxide env registry: ${field} is not a well-formed http(s) URL (got ${JSON.stringify(
        value,
      )})`,
    )
  }
  return value
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

export interface ExtractOxideEnvTupleOptions {
  /**
   * Enforce the strict mainnet (`prod.json`) schema: the a1/SIPA/fee address
   * surface present as well-formed NON-ZERO addresses and a numeric
   * `rollupVersion`. `accountFactory`/`entryPoint`/`ensDomain` are NOT required
   * here — the app hardcodes entryPoint/ensDomain and reads the self-deployed
   * factory from the address registry. Off for testnet/staging/dev/sandbox,
   * which tolerate the leaner tuple.
   */
  requireProdSchema?: boolean
  /**
   * When set, the manifest's `gitSha` MUST equal this or extraction throws —
   * mainnet enforces same-sha parity fatally (vs the non-blocking drift WARN
   * OxideEnvRegistryClient emits for testnet/staging).
   */
  expectedGitSha?: string
  /**
   * In-binary pin for the load-bearing addresses (ULT-308). When set, the
   * extracted tuple's portal/token/l2Token MUST match it case-insensitively or
   * extraction throws — enforced REGARDLESS of requireProdSchema, so it protects
   * testnet/staging (where a swapped address feeds deposit CREATE2 + the TEE
   * signer), not just mainnet.
   */
  manifestPin?: OxideManifestPin
}

/**
 * Apply the strict mainnet gate to an already-extracted tuple. Split out from
 * extractOxideEnvTuple so the cached-tuple path — which restores a persisted
 * OxideEnvTuple without re-parsing the raw manifest — can reuse the exact same
 * checks, so a stale/mismatched cached tuple cannot go live on mainnet.
 */
export function assertProdOxideTuple(tuple: OxideEnvTuple, opts: ExtractOxideEnvTupleOptions): void {
  if (opts.requireProdSchema) {
    if (!/^\d+$/.test(tuple.rollupVersion ?? "")) {
      throw new OxideManifestValidationError(
        `oxide env registry: mainnet manifest has a missing or non-numeric rollupVersion ` +
          `(got ${JSON.stringify(tuple.rollupVersion)})`,
      )
    }
    // a1 / tag resolution reads registry; SIPA + fee wiring reads pool /
    // depositFeeStore / resolverGatewayUrl / l2SipaBroadcaster; token/portal/l2Token
    // are the base tuple. All must be well-formed and non-zero on mainnet.
    requireNonZeroL1Address(tuple.registry, "registry")
    requireNonZeroL1Address(tuple.pool, "pool")
    requireNonZeroL1Address(tuple.depositFeeStore, "depositFeeStore")
    requireNonZeroL2Address(tuple.l2SipaBroadcaster, "l2SipaBroadcaster")
    requireHttpUrl(tuple.resolverGatewayUrl, "resolverGatewayUrl")
    requireNonZeroL1Address(tuple.token, "token")
    requireNonZeroL1Address(tuple.portal, "portal")
    requireNonZeroL2Address(tuple.l2Token, "l2Token")
  }
  if (opts.expectedGitSha && tuple.gitSha !== opts.expectedGitSha) {
    throw new OxideManifestValidationError(
      `oxide env registry: mainnet manifest gitSha ${JSON.stringify(tuple.gitSha)} != expected ` +
        `${JSON.stringify(opts.expectedGitSha)} — same-sha parity is enforced on mainnet.`,
    )
  }
}

/**
 * Enforce the in-binary address pin (ULT-308) on an already-extracted tuple:
 * `portal`/`token`/`l2Token` MUST case-insensitively equal the pinned values or
 * this throws, naming the mismatched field. The manifest is fetched over the
 * network and applied after STRUCTURAL validation only, so a swapped
 * portal/token/l2Token would otherwise flow into deposit CREATE2 + the TEE
 * signer and could redirect funds. The pin is trusted over the manifest and is
 * enforced independent of requireProdSchema (it protects testnet/staging too).
 * Split out so the cached-tuple path — which restores a persisted tuple without
 * re-parsing the raw manifest — reuses the exact same check.
 */
export function assertOxideManifestPin(tuple: OxideEnvTuple, pin: OxideManifestPin): void {
  const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  for (const field of ["portal", "token", "l2Token"] as const) {
    if (!eq(tuple[field], pin[field])) {
      throw new OxideManifestValidationError(
        `oxide env registry: ${field} ${JSON.stringify(tuple[field])} does not match the ` +
          `in-binary pin ${JSON.stringify(pin[field])} (ULT-308) — refusing the manifest tuple.`,
      )
    }
  }
}

/**
 * Validate an env-registry manifest (schema v2) and extract the pinned
 * version's `current` tuple plus its parsed timestamp. Throws
 * `OxideManifestValidationError` on any structural/format problem so callers
 * can classify it as `manifest-incompatible` and fail closed.
 *
 * Strictness is deliberate-but-scoped: the load-bearing fields (the four
 * addresses/URL + timestamp, which drives monotonic apply) are format-checked;
 * informational fields (gitSha, pcr0, rollupVersion) are copied as strings
 * when present so a cosmetic manifest change cannot brick address resolution.
 */
export function extractOxideEnvTuple(
  manifest: unknown,
  version: string,
  opts?: ExtractOxideEnvTupleOptions,
): { tuple: OxideEnvTuple; timestampMs: number } {
  if (!isRecord(manifest)) {
    throw new OxideManifestValidationError("oxide env registry: manifest is not an object")
  }
  if (manifest.schemaVersion !== "2") {
    throw new OxideManifestValidationError(
      `oxide env registry: unsupported schemaVersion ${JSON.stringify(
        manifest.schemaVersion,
      )} (expected "2")`,
    )
  }
  if (!isRecord(manifest.versions)) {
    throw new OxideManifestValidationError("oxide env registry: missing versions map")
  }
  const versionBlock = manifest.versions[version]
  if (!isRecord(versionBlock)) {
    throw new OxideManifestValidationError(
      `oxide env registry: no entry for pinned version ${JSON.stringify(
        version,
      )} — app update may be required`,
    )
  }
  if (!isRecord(versionBlock.current)) {
    throw new OxideManifestValidationError(
      `oxide env registry: versions.${version}.current is missing`,
    )
  }
  const current = versionBlock.current
  // Schema-v2 `dev.json` relocated the deployment-wide `token` / `certManager` /
  // `nitroValidator` into a top-level `shared` block (sibling of `versions`);
  // `staging.json` still carries them flat in `current`. Read `shared` once and
  // source those three fields `shared ?? current` (see the header note).
  const shared: Record<string, unknown> = isRecord(manifest.shared) ? manifest.shared : {}

  const timestamp = requirePattern(current.timestamp, /^\d{4}-\d{2}-\d{2}T/, "timestamp")
  const timestampMs = Date.parse(timestamp)
  if (Number.isNaN(timestampMs)) {
    throw new OxideManifestValidationError(
      `oxide env registry: timestamp is not parseable (got ${JSON.stringify(timestamp)})`,
    )
  }

  const tuple: OxideEnvTuple = {
    version: optionalString(current.version) ?? version,
    gitSha: optionalString(current.gitSha) ?? "",
    timestamp,
    portal: requirePattern(current.portal, L1_ADDRESS, "portal"),
    token: requirePattern(shared.token ?? current.token, L1_ADDRESS, "token"),
    l2Token: requirePattern(current.l2Token, L2_ADDRESS, "l2Token"),
    enclaveUrl: requireHttpUrl(current.enclaveUrl, "enclaveUrl"),
    pcr0: optionalString(current.pcr0) ?? "",
    rollupVersion: optionalString(current.rollupVersion) ?? "",
    certManager: optionalString(shared.certManager ?? current.certManager),
    nitroValidator: optionalString(shared.nitroValidator ?? current.nitroValidator),
    registry: optionalString(shared.registry ?? current.registry),
    accountFactory: optionalString(shared.accountFactory ?? current.accountFactory),
    paymaster: optionalString(shared.paymaster ?? current.paymaster),
    entryPoint: optionalString(shared.entryPoint ?? current.entryPoint),
    ensDomain: optionalString(shared.ensDomain ?? current.ensDomain),
    sipaFactory: optionalString(shared.sipaFactory ?? current.sipaFactory),
    depositFeeStore: optionalString(shared.depositFeeStore ?? current.depositFeeStore),
    resolverProofVerifier: optionalString(
      shared.resolverProofVerifier ?? current.resolverProofVerifier,
    ),
    resolverGatewayUrl: optionalString(shared.resolverGatewayUrl ?? current.resolverGatewayUrl),
    pool: optionalString(current.pool),
    subsidyManager: optionalString(current.subsidyManager),
    l2SipaBroadcaster: optionalString(current.l2SipaBroadcaster),
    frozenNotesRefundVerifier: optionalString(current.frozenNotesRefundVerifier),
    frozenDepositRefundVerifier: optionalString(current.frozenDepositRefundVerifier),
    unprocessedDepositRefundVerifier: optionalString(current.unprocessedDepositRefundVerifier),
    frozenNotesRefundVkSha256: optionalString(current.frozenNotesRefundVkSha256),
    frozenDepositRefundVkSha256: optionalString(current.frozenDepositRefundVkSha256),
  }
  // The in-binary address pin (ULT-308) is enforced FIRST and regardless of
  // requireProdSchema — it closes the swapped-address cascade on every network,
  // not just under the mainnet prod gate.
  if (opts?.manifestPin) assertOxideManifestPin(tuple, opts.manifestPin)
  if (opts) assertProdOxideTuple(tuple, opts)
  return { tuple: Object.freeze(tuple), timestampMs }
}
