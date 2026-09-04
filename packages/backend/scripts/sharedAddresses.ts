/**
 * The band-invariant L1 contracts a v5 sandbox band adopts from the v4 band's manifest, and the
 * pure reader that extracts + validates them (plan U1). Kept dependency-free so the deploy script
 * and its test both consume it without the heavy @aztec/@oxide deploy imports.
 *
 * registry, accountMetadataRegistry, sipaFactory, sipaResolver, and resolverProofVerifier are ONE
 * deploy group (the resolver module binds the verifier, and the name registry binds both the
 * resolver and the metadata registry) — adopt or deploy them together, never split.
 * `accountMetadataRegistry`, `sipaResolver` and `registrationController` are optional in the adopt
 * path for the same reason: a v4 band's manifest predates the splits and carries none of them.
 * Sharing token + registry across bands is what makes the migration reclaim work: the exited v4
 * token IS the v5 portal's underlying, and the user's record is flipped in place rather than
 * re-created.
 */

export const L1_ADDRESS = /^0x[0-9a-fA-F]{40}$/

export interface SharedAddresses {
  token: string
  registry: string
  /** The NameRegistry's AccountMetadataRegistry. Absent when adopting a band that predates the
   *  split; the deploy then reads the pointer off the registry. */
  accountMetadataRegistry?: string
  accountFactory: string
  paymaster: string
  sipaFactory: string
  depositFeeStore: string
  resolverProofVerifier: string
  zkTranscriptLib?: string
  nitroValidator: string
  /** RegistrationController blessed on the registry. Absent when adopting a v4 band (pre-controller). */
  registrationController?: string
  /** The NamePortal the controller notifies. Absent when adopting a band that predates it. */
  namePortal?: string
  /** The CCIP resolution module the registry points at through `latestResolver`. Absent when
   *  adopting a v4 band, whose registry predates the resolver split and resolves in-place. */
  sipaResolver?: string
}

const SHARED_ADOPT_FIELDS = [
  "token",
  "registry",
  "accountFactory",
  "paymaster",
  "sipaFactory",
  "depositFeeStore",
  "resolverProofVerifier",
  "nitroValidator",
] as const

function isZeroAddress(value: string): boolean {
  return /^0x0+$/i.test(value)
}

/**
 * The registry slot's key across manifest generations: the `nameRegistry` key and its pre-split
 * spellings (`accountRegistry`, and the schema-v2 `registry` the frozen v4 band publishes).
 */
export function sharedRegistry(shared: Record<string, unknown>): unknown {
  return shared.nameRegistry ?? shared.accountRegistry ?? shared.registry
}

/**
 * Read the shared L1 addresses from a band manifest's `shared` block. Every shared field must be
 * a present, non-zero L1 address — a missing one fails loudly rather than silently deploying a
 * fresh (band-diverging) copy of a contract that must be shared.
 */
export function extractSharedAddresses(manifest: unknown): SharedAddresses {
  const root = manifest as { shared?: Record<string, unknown> } | null
  const shared = root && typeof root === "object" ? root.shared : undefined
  if (!shared || typeof shared !== "object") {
    throw new Error("adopt-shared: manifest has no `shared` block")
  }
  const out: Record<string, string> = {}
  for (const field of SHARED_ADOPT_FIELDS) {
    const value =
      field === "registry"
        ? sharedRegistry(shared as Record<string, unknown>)
        : (shared as Record<string, unknown>)[field]
    if (typeof value !== "string" || !L1_ADDRESS.test(value) || isZeroAddress(value)) {
      throw new Error(
        `adopt-shared: shared.${field} is missing or not a non-zero L1 address (got ${JSON.stringify(
          value,
        )})`,
      )
    }
    out[field] = value
  }
  const optional = (key: string): string | undefined => {
    const value = (shared as Record<string, unknown>)[key]
    return typeof value === "string" && L1_ADDRESS.test(value) && !isZeroAddress(value)
      ? value
      : undefined
  }
  return {
    ...(out as unknown as SharedAddresses),
    zkTranscriptLib: optional("zkTranscriptLib"),
    accountMetadataRegistry: optional("accountMetadataRegistry"),
  }
}
