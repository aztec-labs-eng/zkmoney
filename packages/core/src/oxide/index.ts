// Pure validation + extraction for oxide's hosted env-registry manifest
// (schema v2 or v3 under a version pin; schema v4 under a portal pin, see
// `extractPinnedOxideEnvTuple`). Lives in the leaf package so every consumer shares ONE
// canonical validator with zero `@aztec/*` runtime weight:
//   - `@obsidion/contracts` OxideEnvRegistryClient (the runtime tuple client)
//   - front-core's loadOxideManifestTuple (wallet-side fetch seam)
//   - account-service's own loader (backend-side; cannot take front-core's weight)
//
// The manifest's `versions.<pinned>.current` block carries the ATOMIC tuple:
// attestation couples `enclaveUrl` ↔ `portal` ↔ `pcr0` (the enclave is verified
// against the on-chain portal binding), so consumers must never mix that triple
// across tuples or sources. The LIVE triple is read only from `current`;
// `history[]` tuples (extractOxideEnvHistory) identify retired deployments for
// residual-funds detection AND supply the enclave the migration burn is
// co-signed against — a historic entry's `enclaveUrl` ↔ `portal` ↔ `pcr0`
// triple stays atomic exactly like `current`'s, and oxide keeps a retired
// enclave serving through the migration window (a dead one fails the burn
// loudly, never silently). Schema v2's `dev.json`
// additionally relocated the deployment-wide `token` / `certManager` /
// `nitroValidator` into a top-level `shared` block (sibling of `versions`);
// those three are sourced `shared ?? current` (the `current` fallback covers
// `staging.json`'s flat layout) and are safe to take from `shared` within the
// same manifest fetch because they are not part of the enclave↔portal↔pcr0
// attestation triple.

import type { OxideEnvProfile, OxideEnvTuple } from "../types/index.js"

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
  if (isAllZeroHex(v))
    throw new OxideManifestValidationError(`oxide env registry: ${field} is the zero address`)
  return v
}

/** L2 address that is well-formed AND not the zero address. */
export function requireNonZeroL2Address(value: unknown, field: string): string {
  const v = requirePattern(value, L2_ADDRESS, field)
  if (isAllZeroHex(v))
    throw new OxideManifestValidationError(`oxide env registry: ${field} is the zero address`)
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
   * here — the app hardcodes entryPoint/ensDomain, and the factory (oxide's on
   * every network) is demanded non-zero by its consumers, not by the parser,
   * so a pre-ship prod.json still parses. Off for testnet/staging/dev/sandbox,
   * which tolerate the leaner tuple.
   */
  requireProdSchema?: boolean
  /**
   * When set, the manifest's `gitSha` MUST equal this or extraction throws —
   * mainnet enforces same-sha parity fatally (vs the non-blocking drift WARN
   * OxideEnvRegistryClient emits for testnet/staging).
   */
  expectedGitSha?: string
}

/**
 * Apply the strict mainnet gate to an already-extracted tuple. Split out from
 * extractOxideEnvTuple so a caller holding a tuple it did not parse itself runs
 * the exact same checks, and no unvetted tuple can go live on mainnet.
 */
export function assertProdOxideTuple(
  tuple: OxideEnvTuple,
  opts: ExtractOxideEnvTupleOptions,
): void {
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
    // Optional — a manifest without the swap stack simply offers no swap routes. A PUBLISHED
    // placeholder is the dangerous case: the burn pays a CREATE2 escrow derived from this factory,
    // and nothing can ever deploy at an address derived from zero.
    if (tuple.swapEscrowFactory !== undefined) {
      requireNonZeroL1Address(tuple.swapEscrowFactory, "swapEscrowFactory")
    }
  }
  if (opts.expectedGitSha && tuple.gitSha !== opts.expectedGitSha) {
    throw new OxideManifestValidationError(
      `oxide env registry: mainnet manifest gitSha ${JSON.stringify(tuple.gitSha)} != expected ` +
        `${JSON.stringify(opts.expectedGitSha)} — same-sha parity is enforced on mainnet.`,
    )
  }
}

/**
 * Validate an env-registry manifest (schema v2 or v3) and extract the pinned
 * version's `current` tuple plus its parsed timestamp. Throws
 * `OxideManifestValidationError` on any structural/format problem so callers
 * can classify it as `manifest-incompatible` and fail closed.
 *
 * Strictness is deliberate-but-scoped: the load-bearing fields (the four
 * addresses/URL + timestamp, which drives monotonic apply) are format-checked;
 * informational fields (gitSha, pcr0, rollupVersion) are copied as strings
 * when present so a cosmetic manifest change cannot brick address resolution.
 */
/** Shared schema gates + version-block lookup for `current` and `history` extraction. */
function requireVersionBlock(
  manifest: unknown,
  version: string,
): { versionBlock: Record<string, unknown>; shared: Record<string, unknown> } {
  if (!isRecord(manifest)) {
    throw new OxideManifestValidationError("oxide env registry: manifest is not an object")
  }
  // v2 spells the shared name registry `registry` and the per-version fee-subsidy contract
  // `subsidyManager`; v3 spells them `nameRegistry` and `depositSubsidyManager`. Both spellings
  // are read below so a v2 env (mainnet's `prod.json`) keeps resolving.
  if (manifest.schemaVersion !== "2" && manifest.schemaVersion !== "3") {
    throw new OxideManifestValidationError(
      `oxide env registry: unsupported schemaVersion ${JSON.stringify(
        manifest.schemaVersion,
      )} (expected "2" or "3")`,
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
  // Schema-v2 `dev.json` relocated the deployment-wide `token` / `certManager` /
  // `nitroValidator` into a top-level `shared` block (sibling of `versions`);
  // `staging.json` still carries them flat in the entry. Read `shared` once and
  // source those fields `shared ?? entry` (see the header note).
  const shared: Record<string, unknown> = isRecord(manifest.shared) ? manifest.shared : {}
  return { versionBlock, shared }
}

export function extractOxideEnvTuple(
  manifest: unknown,
  version: string,
  opts?: ExtractOxideEnvTupleOptions,
): { tuple: OxideEnvTuple; timestampMs: number } {
  const { versionBlock, shared } = requireVersionBlock(manifest, version)
  if (!isRecord(versionBlock.current)) {
    throw new OxideManifestValidationError(
      `oxide env registry: versions.${version}.current is missing`,
    )
  }
  const parsed = parseDeploymentEntry(versionBlock.current, shared, version)
  if (opts) assertProdOxideTuple(parsed.tuple, opts)
  return parsed
}

/**
 * The retired deployments of a version stream (`versions.<v>.history[]`), newest-first as
 * published. Every historic portal may still hold user funds, so these tuples are the residual
 * probe's inputs. Absent or empty history → `[]`; a malformed entry throws — one validator, one
 * strictness (callers that want lenience catch).
 */
export function extractOxideEnvHistory(manifest: unknown, version: string): OxideEnvTuple[] {
  const { versionBlock, shared } = requireVersionBlock(manifest, version)
  const history = versionBlock.history
  if (history === undefined || history === null) return []
  if (!Array.isArray(history)) {
    throw new OxideManifestValidationError(
      `oxide env registry: versions.${version}.history is not an array`,
    )
  }
  return history.map((entry, i) => {
    if (!isRecord(entry)) {
      throw new OxideManifestValidationError(
        `oxide env registry: versions.${version}.history[${i}] is not an object`,
      )
    }
    return parseDeploymentEntry(entry, shared, version).tuple
  })
}

/** Validate one deployment entry (`current` or a `history[]` element) into an OxideEnvTuple. */
function parseDeploymentEntry(
  current: Record<string, unknown>,
  shared: Record<string, unknown>,
  version: string,
): { tuple: OxideEnvTuple; timestampMs: number } {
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
    // `shared.registry` is the live mainnet `prod.json` spelling — the one pre-split document a
    // shipped client still reads, and the prod gate demands the field. Envs on `accountRegistry`
    // are pre-split, and this client cannot serve one: it needs an accountMetadataRegistry.
    registry: optionalString(shared.nameRegistry ?? current.nameRegistry ?? shared.registry),
    accountMetadataRegistry: optionalString(
      shared.accountMetadataRegistry ?? current.accountMetadataRegistry,
    ),
    accountFactory: optionalString(shared.accountFactory ?? current.accountFactory),
    registrationController: optionalString(
      shared.registrationController ?? current.registrationController,
    ),
    namePortal: optionalString(shared.namePortal ?? current.namePortal),
    paymaster: optionalString(shared.paymaster ?? current.paymaster),
    entryPoint: optionalString(shared.entryPoint ?? current.entryPoint),
    ensDomain: optionalString(shared.ensDomain ?? current.ensDomain),
    sipaFactory: optionalString(shared.sipaFactory ?? current.sipaFactory),
    sipaResolver: optionalString(shared.sipaResolver ?? current.sipaResolver),
    depositFeeStore: optionalString(shared.depositFeeStore ?? current.depositFeeStore),
    resolverProofVerifier: optionalString(
      shared.resolverProofVerifier ?? current.resolverProofVerifier,
    ),
    resolverGatewayUrl: optionalString(shared.resolverGatewayUrl ?? current.resolverGatewayUrl),
    pool: optionalString(current.pool),
    subsidyManager: optionalString(current.depositSubsidyManager ?? current.subsidyManager),
    withdrawalSubsidyManager: optionalString(current.withdrawalSubsidyManager),
    l2SipaBroadcaster: optionalString(current.l2SipaBroadcaster),
    frozenNotesRefundVerifier: optionalString(current.frozenNotesRefundVerifier),
    frozenDepositRefundVerifier: optionalString(current.frozenDepositRefundVerifier),
    unprocessedDepositRefundVerifier: optionalString(current.unprocessedDepositRefundVerifier),
    frozenNotesRefundVkSha256: optionalString(current.frozenNotesRefundVkSha256),
    frozenDepositRefundVkSha256: optionalString(current.frozenDepositRefundVkSha256),
    swapEscrowFactory: optionalString(current.swapEscrowFactory),
    fpcBeneficiary: optionalString(current.fpcBeneficiary),
    fpcBeneficiarySalt: optionalString(current.fpcBeneficiarySalt),
  }
  return { tuple: Object.freeze(tuple), timestampMs }
}

const DEPLOYMENT_SCHEMA_VERSION = "1"

/** Manifest v4: `{ schemaVersion: "4", deployments: [Deployment…] }`, one self-contained entry per portal. */
function requireDeployments(manifest: unknown): Record<string, unknown>[] {
  if (!isRecord(manifest)) {
    throw new OxideManifestValidationError("oxide env registry: manifest is not an object")
  }
  if (manifest.schemaVersion !== "4") {
    throw new OxideManifestValidationError(
      `oxide env registry: unsupported schemaVersion ${JSON.stringify(
        manifest.schemaVersion,
      )} (expected "4")`,
    )
  }
  if (!Array.isArray(manifest.deployments)) {
    throw new OxideManifestValidationError("oxide env registry: missing deployments array")
  }
  return manifest.deployments.map((entry, i) => {
    if (!isRecord(entry)) {
      throw new OxideManifestValidationError(
        `oxide env registry: deployments[${i}] is not an object`,
      )
    }
    return entry
  })
}

function requireEntrySchema(entry: Record<string, unknown>): void {
  if (entry.schemaVersion !== DEPLOYMENT_SCHEMA_VERSION) {
    throw new OxideManifestValidationError(
      `oxide env registry: deployment ${JSON.stringify(entry.portal)} has schemaVersion ` +
        `${JSON.stringify(entry.schemaVersion)} (expected "${DEPLOYMENT_SCHEMA_VERSION}")`,
    )
  }
}

function samePortal(entry: Record<string, unknown>, portal: string): boolean {
  return typeof entry.portal === "string" && entry.portal.toLowerCase() === portal.toLowerCase()
}

/** The v4 entry pinned by portal. Absent ⇒ throws naming the pin and every available portal. */
export function selectDeployment(
  manifest: unknown,
  pin: { portal: string },
): Record<string, unknown> {
  const deployments = requireDeployments(manifest)
  const hit = deployments.find((entry) => samePortal(entry, pin.portal))
  if (!hit) {
    const available = deployments.map((entry) => String(entry.portal)).join(", ") || "none"
    throw new OxideManifestValidationError(
      `oxide env registry: no deployment for pinned portal ${pin.portal} (available: ${available}) ` +
        "— profile fix or app update may be required",
    )
  }
  requireEntrySchema(hit)
  return hit
}

/** One v4 entry → OxideEnvTuple, field for field; `timestamp` is the entry's `updatedAt`. */
export function parseDeployment(entry: Record<string, unknown>): {
  tuple: OxideEnvTuple
  timestampMs: number
} {
  requireEntrySchema(entry)
  const updatedAt = requirePattern(entry.updatedAt, /^\d{4}-\d{2}-\d{2}T/, "updatedAt")
  const timestampMs = Date.parse(updatedAt)
  if (Number.isNaN(timestampMs)) {
    throw new OxideManifestValidationError(
      `oxide env registry: updatedAt is not parseable (got ${JSON.stringify(updatedAt)})`,
    )
  }
  const tuple: OxideEnvTuple = {
    version: requirePattern(entry.label, /\S/, "label"),
    gitSha: optionalString(entry.gitSha) ?? "",
    timestamp: updatedAt,
    portal: requirePattern(entry.portal, L1_ADDRESS, "portal"),
    token: requirePattern(entry.token, L1_ADDRESS, "token"),
    l2Token: requirePattern(entry.l2Token, L2_ADDRESS, "l2Token"),
    enclaveUrl: requireHttpUrl(entry.enclaveUrl, "enclaveUrl"),
    pcr0: optionalString(entry.pcr0) ?? "",
    rollupVersion: requirePattern(entry.rollupVersion, /^\d+$/, "rollupVersion"),
    chainId: requirePattern(entry.chainId, /^[1-9]\d*$/, "chainId"),
    certManager: optionalString(entry.certManager),
    nitroValidator: optionalString(entry.nitroValidator),
    registry: optionalString(entry.nameRegistry),
    accountMetadataRegistry: optionalString(entry.accountMetadataRegistry),
    accountFactory: optionalString(entry.accountFactory),
    registrationController: optionalString(entry.registrationController),
    paymaster: optionalString(entry.paymaster),
    entryPoint: optionalString(entry.entryPoint),
    ensDomain: optionalString(entry.ensDomain),
    sipaFactory: optionalString(entry.sipaFactory),
    sipaResolver: optionalString(entry.sipaResolver),
    depositFeeStore: optionalString(entry.depositFeeStore),
    resolverProofVerifier: optionalString(entry.resolverProofVerifier),
    resolverGatewayUrl: optionalString(entry.resolverGatewayUrl),
    pool: optionalString(entry.pool),
    subsidyManager: optionalString(entry.depositSubsidyManager),
    withdrawalSubsidyManager: optionalString(entry.withdrawalSubsidyManager),
    l2SipaBroadcaster: optionalString(entry.l2SipaBroadcaster),
    frozenNotesRefundVerifier: optionalString(entry.frozenNotesRefundVerifier),
    frozenDepositRefundVerifier: optionalString(entry.frozenDepositRefundVerifier),
    unprocessedDepositRefundVerifier: optionalString(entry.unprocessedDepositRefundVerifier),
    frozenNotesRefundVkSha256: optionalString(entry.frozenNotesRefundVkSha256),
    frozenDepositRefundVkSha256: optionalString(entry.frozenDepositRefundVkSha256),
    swapEscrowFactory: optionalString(entry.swapEscrowFactory),
    fpcBeneficiary: optionalString(entry.fpcBeneficiary),
    fpcBeneficiarySalt: optionalString(entry.fpcBeneficiarySalt),
  }
  return { tuple: Object.freeze(tuple), timestampMs }
}

/**
 * Every other entry on the pinned deployment's rollup: the deployments a user of the pin may
 * still hold funds on. An entry of an unknown schema is skipped with its reason; a malformed
 * known-schema entry throws.
 */
export function migrationSources(
  manifest: unknown,
  pinned: OxideEnvTuple,
): { sources: OxideEnvTuple[]; skipped: { portal: string; reason: string }[] } {
  const sources: OxideEnvTuple[] = []
  const skipped: { portal: string; reason: string }[] = []
  for (const entry of requireDeployments(manifest)) {
    if (samePortal(entry, pinned.portal)) continue
    if (entry.schemaVersion !== DEPLOYMENT_SCHEMA_VERSION) {
      skipped.push({
        portal: String(entry.portal),
        reason: `schemaVersion ${JSON.stringify(
          entry.schemaVersion,
        )} (expected "${DEPLOYMENT_SCHEMA_VERSION}")`,
      })
      continue
    }
    const { tuple } = parseDeployment(entry)
    if (tuple.rollupVersion === pinned.rollupVersion) sources.push(tuple)
  }
  return { sources, skipped }
}

/** The one dispatcher: a profile with `portal` reads v4; without it, the v3 path. */
export function extractPinnedOxideEnvTuple(
  manifest: unknown,
  profile: Pick<OxideEnvProfile, "version" | "portal">,
  opts?: ExtractOxideEnvTupleOptions,
): { tuple: OxideEnvTuple; timestampMs: number } {
  if (!profile.portal) return extractOxideEnvTuple(manifest, profile.version, opts)
  const parsed = parseDeployment(selectDeployment(manifest, { portal: profile.portal }))
  if (opts) assertProdOxideTuple(parsed.tuple, opts)
  return parsed
}
