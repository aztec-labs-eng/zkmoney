/**
 * The band-invariant L1 contracts a v5 sandbox band adopts from the v4 band's manifest, and the
 * pure reader that extracts + validates them (plan U1). Kept dependency-free so the deploy script
 * and its test both consume it without the heavy @aztec/@oxide deploy imports.
 *
 * registry, sipaFactory, sipaResolver, and resolverProofVerifier are ONE deploy group (the resolver
 * module binds the verifier and the registry binds the resolver) — adopt or deploy them together,
 * never split. Only `sipaResolver` is optional in the adopt path, for the same reason
 * `registrationController` is: a v4 band's manifest predates the split and carries neither. Sharing token + registry
 * across bands is what makes the migration reclaim work: the exited v4 token IS the v5 portal's
 * underlying, and the user's registry record is flipped in place rather than re-created.
 */

export const L1_ADDRESS = /^0x[0-9a-fA-F]{40}$/

export interface SharedAddresses {
  token: string
  registry: string
  accountFactory: string
  paymaster: string
  sipaFactory: string
  depositFeeStore: string
  resolverProofVerifier: string
  zkTranscriptLib?: string
  nitroValidator: string
  /** RegistrationController blessed on the registry. Absent when adopting a v4 band (pre-controller). */
  registrationController?: string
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
 * Read the shared L1 addresses from a band manifest's `shared` block. Every shared field must be
 * a present, non-zero L1 address — a missing one fails loudly rather than silently deploying a
 * fresh (band-diverging) copy of a contract that must be shared. The registry slot reads both the
 * schema-v3 `accountRegistry` key and the schema-v2 `registry` key (the frozen v4 band publishes
 * v2).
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
        ? ((shared as Record<string, unknown>).accountRegistry ??
          (shared as Record<string, unknown>).registry)
        : (shared as Record<string, unknown>)[field]
    if (typeof value !== "string" || !L1_ADDRESS.test(value) || isZeroAddress(value)) {
      throw new Error(
        `adopt-shared: shared.${field} is missing or not a non-zero L1 address (got ${JSON.stringify(value)})`,
      )
    }
    out[field] = value
  }
  const zk = (shared as Record<string, unknown>).zkTranscriptLib
  const zkTranscriptLib =
    typeof zk === "string" && L1_ADDRESS.test(zk) && !isZeroAddress(zk) ? zk : undefined
  return { ...(out as unknown as SharedAddresses), zkTranscriptLib }
}
