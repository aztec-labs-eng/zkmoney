import { Fr } from "@aztec/aztec.js/fields"
import type { PrfSlot } from "@obsidion/core/types"

export type { PrfSlot }

/**
 * Human-readable label the MSK PRF salt is derived from. Never fed to the
 * authenticator directly — see `MSK_PRF_SALT`.
 */
export const MSK_PRF_SALT_LABEL = "obsidion.wallet.msk.prf.salt.v1"

/**
 * Salt for the WebAuthn PRF evaluation that derives the wallet master secret
 * key (MSK) from a passkey: the CANONICAL 32-byte input
 * `SHA-256(utf8(MSK_PRF_SALT_LABEL))`, precomputed and frozen.
 *
 * Canonicalization follows the prf-compat harness (`canonicalPrfInput` in
 * prf-compat/packages/probe/src/prf.ts): WebAuthn-L3 says PRF inputs SHOULD
 * be exactly 32 bytes, and implementations differ in how they normalize
 * inputs that aren't (hash vs pad vs pass-through). Pre-hashing client-side
 * removes that variance.
 *
 * Browser byte-compatibility is provider-dependent. A browser always applies the
 * WebAuthn PRF contextualization `K(x) = SHA-256("WebAuthn PRF" ‖ 0x00 ‖ x)`
 * before the authenticator, producing `HMAC(CredRandom, K(C))`. On iOS native,
 * some providers apply `K` internally — iCloud Keychain, the Apple security-key
 * path, and 1Password — so the browser value lands in `eval.first` (raw `C`).
 * Google Password Manager does NOT apply `K`, so the browser value lands in
 * `eval.second` (pre-hashed `K(C)`). We therefore send BOTH salts at every
 * ceremony and pick the slot by the credential's provider AAGUID (`pickPrfSlot`);
 * deriving from `first` unconditionally would bind a GPM wallet to a value no
 * browser can reproduce.
 *
 * The MSK is `PRF(credential, MSK_PRF_SALT)` reduced into the BN254 scalar
 * field, so anyone holding the (iCloud-synced) passkey can regenerate the
 * exact same MSK at login — no raw-secret sync needed.
 *
 * NEVER change this value: every account's address derives from the MSK, so
 * a different salt silently derives a *different* wallet for the same
 * passkey. If a new scheme is ever needed, add a v2 salt alongside and keep
 * v1 for existing credentials. A unit test pins these bytes to
 * `SHA-256(MSK_PRF_SALT_LABEL)` so the constant cannot silently drift.
 */
export const MSK_PRF_SALT: Uint8Array = new Uint8Array(
  Buffer.from("a8e51261f6a147fd70b4506ac31275c61255aa4054b8fb72c169a180242fbbc6", "hex"),
)

/**
 * Derive the MSK from a PRF output. The PRF output is 32 uniformly random
 * bytes; `fromBufferReduce` maps them into the field (the modulo bias is
 * cryptographically negligible).
 *
 * Requires EXACTLY 32 bytes: a shorter value is not a valid PRF output, and a
 * longer one means the decoder accepted a malformed/garbage shape — both must
 * be rejected on the MSK path rather than silently reduced, so a corrupt slot
 * never yields a derivable-but-wrong key.
 */
export function deriveMskFromPrfOutput(prfOutput: Uint8Array): Fr {
  if (prfOutput.length !== 32) {
    throw new Error(`PRF output must be exactly 32 bytes, got ${prfOutput.length}`)
  }
  return Fr.fromBufferReduce(Buffer.from(prfOutput))
}

/**
 * WebAuthn PRF contextualization `K(x) = SHA-256("WebAuthn PRF" ‖ 0x00 ‖ x)`.
 *
 * This is the transform a browser applies to a PRF salt before the
 * authenticator sees it. We compute it client-side for `eval.second` so that
 * on iOS native (where the OS does NOT contextualize) a provider that passes
 * the salt through unchanged (Google Password Manager) still produces the same
 * value a browser would. `canonical` is the already-hashed 32-byte `C`.
 */
export async function contextualize(canonical: Uint8Array): Promise<Uint8Array> {
  const prefix = new TextEncoder().encode("WebAuthn PRF") // 12 ASCII bytes
  const buf = new Uint8Array(prefix.length + 1 + canonical.length)
  buf.set(prefix, 0)
  buf[prefix.length] = 0x00
  buf.set(canonical, prefix.length + 1)
  const digest = await crypto.subtle.digest("SHA-256", buf.buffer as ArrayBuffer)
  return new Uint8Array(digest)
}

// ── AAGUID → PRF slot (the unrecoverable-wallet decision; fail closed) ──────
//
// Empirically verified (prf-compat): iCloud Keychain and Apple's security-key
// path (2026-06-10), and 1Password (live telemetry 2026-06-16), land the
// browser-reproducible value in `first`; Google Password Manager lands it in
// `second`. 1Password contextualizes `K` internally on iOS native like iCloud,
// and our recovery is iOS-native-only, so the cross-platform `second` case never
// applies to us. Every other provider's contextualization behavior is UNMEASURED,
// so it must fail closed — binding an MSK to an unverified slot risks a wallet no
// browser can ever recover.

/** All-zeros AAGUID — iCloud Keychain reports this on iOS native. */
export const ZERO_AAGUID = "00000000-0000-0000-0000-000000000000"
/** Apple iCloud Keychain (when a non-zero AAGUID is surfaced). */
export const APPLE_ICLOUD_AAGUID = "fbfc3007-154e-4ecc-8c0b-6e020557d7bd"
/** Google Password Manager — does NOT contextualize → slot `second`. */
export const GPM_AAGUID = "ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4"

/**
 * 1Password — contextualizes `K` internally on iOS native (like iCloud), so the
 * browser-reproducible value lands in slot `first`. Verified via prf-compat live
 * telemetry 2026-06-16 (all 7 testers, native recovery → `first`, 0 exceptions).
 * Recovery is iOS-native-only; the cross-platform path (→ `second`) is unsupported.
 */
export const ONEPASSWORD_AAGUID = "bada5566-a7aa-401f-bd96-45619a55120d"

// NOTE: Apple "managed" AAGUID dd4ec289-e01d-41c9-bb89-70fa845d4bf2 is
// deliberately NOT trusted here. Its contextualization is unverified, so it
// must fall through to the fail-closed throw until measured. Do not add it to
// the trusted set without empirical confirmation.

/**
 * Recognized YubiKey 5–family security keys (FIDO MDS `hmac-secret`). Apple's
 * security-key path contextualizes `K` internally like iCloud, so the
 * browser-reproducible value lands in slot `first`. Only `d7781e5d…` is
 * iOS-measured (prf-compat loud-ember 2026-06-10); the rest are FIDO-MDS family
 * (the slot is uniform via Apple's OS layer, and R10 verify-before-commit
 * catches a mismatch at recovery). This is a device-ACCEPTANCE set: the
 * security-key slot is ultimately fixed by the authenticator TYPE (we dispatched
 * `createSecurityKey`), not by this AAGUID, which `attestation:"none"` may zero.
 * Other FIDO2 devices are a separate workstream — each needs its own measurement.
 */
export const SECURITY_KEY_AAGUIDS: ReadonlySet<string> = new Set([
  "d7781e5d-e353-46aa-afe2-3ca49f13332a", // YubiKey 5 Series with NFC — empirically proven (prf-compat 2026-06-10)
  "cb69481e-8ff7-4039-93ec-0a2729a154a8", // YubiKey 5 USB-A (FIDO2)
  "ee882879-721c-4913-9775-3dfcce97072a", // YubiKey 5 USB-C (FIDO2)
  "2fc0579f-8113-47ea-b116-bb5a8db9202a", // YubiKey 5 NFC
  "fa2b99dc-9e39-4257-8f92-4a30d23c4118", // YubiKey 5 series (newer)
])

/**
 * Normalize an AAGUID to its canonical lowercase `8-4-4-4-12` form. Accepts
 * input with or without hyphens and in any case; throws if it does not contain
 * exactly 32 hex digits (a malformed AAGUID must not be silently coerced).
 */
export function normalizeAaguid(aaguid: string): string {
  const hex = aaguid.toLowerCase().replace(/[^0-9a-f]/g, "")
  if (hex.length !== 32) {
    throw new Error(`Malformed AAGUID: expected 32 hex digits, got ${hex.length}`)
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/**
 * Pick the PRF slot the MSK must be derived from, by the credential's provider
 * AAGUID. FAIL CLOSED on anything unrecognized: binding the MSK for an
 * unverified provider would risk an unrecoverable wallet.
 *
 * Only valid at CREATE (an assertion has no AAGUID — the chosen slot is then
 * persisted and reused at every login; see `PasskeyIdentityMapStore`).
 */
export function pickPrfSlot(aaguidHex: string): PrfSlot {
  const aaguid = normalizeAaguid(aaguidHex)
  if (aaguid === ZERO_AAGUID) return "first" // iCloud Keychain (zeros on iOS)
  if (aaguid === APPLE_ICLOUD_AAGUID) return "first"
  if (SECURITY_KEY_AAGUIDS.has(aaguid)) return "first" // Apple security-key path blends
  if (aaguid === ONEPASSWORD_AAGUID) return "first" // 1Password contextualizes K internally on iOS native (like iCloud)
  if (aaguid === GPM_AAGUID) return "second" // GPM does NOT blend
  throw new Error(
    `Refusing to create wallet: unrecognized passkey provider AAGUID ${aaguid}. ` +
      `PRF contextualization behavior is unverified for this provider; binding the ` +
      `MSK would risk an unrecoverable wallet.`,
  )
}

/**
 * Decode a `clientExtensionResults.prf.results.first` OR `.second` value
 * returned by react-native-passkey into raw bytes. Slot-agnostic — pass
 * whichever slot you want decoded.
 *
 * The library types it as `Uint8Array | ArrayBuffer | number[] | string`;
 * on iOS the native side JSON-encodes Swift `Data`, which arrives as a
 * standard-base64 string. The indexed-object shape covers a `Uint8Array`
 * that went through `JSON.stringify` (`{"0":n,"1":n,...}`).
 *
 * Returns `undefined` for absent/empty/garbage values (including `{}` and an
 * empty string) so callers can treat "no PRF output for this slot" uniformly;
 * the MSK path additionally requires exactly 32 bytes (`deriveMskFromPrfOutput`).
 */
export function decodePrfOutput(value: unknown): Uint8Array | undefined {
  if (value == null) return undefined
  if (value instanceof Uint8Array) return value.length ? value : undefined
  if (value instanceof ArrayBuffer) {
    return value.byteLength ? new Uint8Array(value) : undefined
  }
  if (Array.isArray(value)) {
    return value.length ? Uint8Array.from(value as number[]) : undefined
  }
  if (typeof value === "string") {
    if (!value) return undefined
    // Tolerate both base64url and standard base64, padded or not.
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/")
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4)
    const bytes = new Uint8Array(Buffer.from(padded, "base64"))
    return bytes.length ? bytes : undefined
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>
    const indices = Object.keys(record)
      .filter((key) => /^\d+$/.test(key))
      .sort((a, b) => Number(a) - Number(b))
    if (!indices.length) return undefined
    return Uint8Array.from(indices.map((key) => Number(record[key])))
  }
  return undefined
}
