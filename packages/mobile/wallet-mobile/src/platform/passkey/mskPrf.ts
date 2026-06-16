import { Fr } from "@aztec/aztec.js/fields"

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
 * removes that variance, and keeps a future web surface byte-compatible:
 * a browser passing these same bytes as `prf.eval.first` contextualizes them
 * exactly like iCloud Keychain does for the native iOS path (prf-compat
 * found Apple's contextualization is provider-dependent — applied for
 * iCloud Keychain, not for third-party providers).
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
 */
export function deriveMskFromPrfOutput(prfOutput: Uint8Array): Fr {
  if (prfOutput.length < 32) {
    throw new Error(`PRF output too short: expected at least 32 bytes, got ${prfOutput.length}`)
  }
  return Fr.fromBufferReduce(Buffer.from(prfOutput))
}

/**
 * Decode the `clientExtensionResults.prf.results.first` value returned by
 * react-native-passkey into raw bytes.
 *
 * The library types it as `Uint8Array | ArrayBuffer | number[] | string`;
 * on iOS the native side JSON-encodes Swift `Data`, which arrives as a
 * standard-base64 string. The indexed-object shape covers a `Uint8Array`
 * that went through `JSON.stringify` (`{"0":n,"1":n,...}`).
 *
 * Returns `undefined` for absent/empty values so callers can treat "no PRF
 * support" uniformly.
 */
export function decodePrfFirstOutput(value: unknown): Uint8Array | undefined {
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
