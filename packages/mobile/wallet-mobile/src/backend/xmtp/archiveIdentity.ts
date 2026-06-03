/**
 * Pure helpers for the XMTP iCloud archive (Unit 4): the opaque object name,
 * the authenticated sidecar, and the R14 clobber decision. Also hosts the
 * generic `sealBundle`/`openBundle` pair (Unit 5) reused by the wallet-state
 * iCloud archive — kept type-agnostic (any JSON value) so this module stays
 * decoupled from wallet-state types.
 *
 * Crypto uses Node's `crypto` API, which on React Native resolves to
 * `react-native-quick-crypto` (see metro alias / crypto-mock) and on vitest is
 * real `node:crypto` — same pattern as MskDerivedCryptoProvider. Everything
 * here is deterministic given its inputs, so it is unit-tested directly.
 */

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "crypto"

/** Metadata committed alongside the archive; the sidecar is the commit point. */
export interface SidecarPayload {
  v: 1
  /** Backup creation time (ns). Drives the R14 recency comparison. */
  exportedAtNs: number
  /** True only when every conversation was active and body-synced (R13). */
  complete: boolean
  /** Installation that produced the archive — diagnostic only; the decision uses (complete, exportedAtNs). */
  installationId: string | null
  /** SHA-256 (hex) of the archive bytes this sidecar commits (integrity bind). */
  archiveSha256: string
}

const GCM = "aes-256-gcm"
const IV_BYTES = 12
const TAG_BYTES = 16
const NAME_HEX_CHARS = 32

function asKey(key: Uint8Array): Buffer {
  if (key.length !== 32) throw new Error(`archive key must be 32 bytes, got ${key.length}`)
  return Buffer.from(key)
}

/**
 * Opaque, env-scoped object name: `HMAC-SHA256(archiveKey, inboxId:env)`,
 * truncated. Non-invertible without the key, so it neither leaks account
 * occupancy nor enables targeted deletion (R9). UX/identity, not a
 * confidentiality control — the bytes are encrypted regardless.
 */
export function archiveObjectName(archiveKey: Uint8Array, inboxId: string, env: string): string {
  return createHmac("sha256", asKey(archiveKey))
    .update(`${inboxId}:${env}`)
    .digest("hex")
    .slice(0, NAME_HEX_CHARS)
}

/** SHA-256 (hex) of the base64-encoded archive bytes. */
export function sha256OfBase64(base64: string): string {
  return createHash("sha256").update(Buffer.from(base64, "base64")).digest("hex")
}

/** AEAD-seal the sidecar under the archive key. Envelope: base64([iv | tag | ciphertext]). */
export function sealSidecar(archiveKey: Uint8Array, payload: SidecarPayload): string {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(GCM, asKey(archiveKey), iv)
  const ct = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(payload), "utf8")), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, tag, ct]).toString("base64")
}

/**
 * Open + authenticate a sealed sidecar. Returns null on any failure (wrong key,
 * tamper, malformed) so a forged or stale sidecar is treated as "no usable
 * sidecar" rather than trusted.
 */
export function openSidecar(archiveKey: Uint8Array, sealedB64: string): SidecarPayload | null {
  try {
    const raw = Buffer.from(sealedB64, "base64")
    if (raw.length < IV_BYTES + TAG_BYTES) return null
    const iv = raw.subarray(0, IV_BYTES)
    const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES)
    const ct = raw.subarray(IV_BYTES + TAG_BYTES)
    const decipher = createDecipheriv(GCM, asKey(archiveKey), iv)
    decipher.setAuthTag(tag)
    const pt = Buffer.concat([decipher.update(ct), decipher.final()])
    const parsed = JSON.parse(pt.toString("utf8")) as SidecarPayload
    if (
      parsed.v !== 1 ||
      typeof parsed.exportedAtNs !== "number" ||
      typeof parsed.complete !== "boolean" ||
      typeof parsed.archiveSha256 !== "string"
    ) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

/**
 * AEAD-seal an arbitrary JSON value under a 32-byte key. Same envelope as
 * `sealSidecar` (`base64([iv | tag | ciphertext])`, AES-256-GCM, a fresh random
 * 12-byte IV per call) but generic, so this module stays decoupled from the
 * wallet-state bundle shape. `value` must be JSON-serializable.
 */
export function sealBundle(key: Uint8Array, value: unknown): string {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(GCM, asKey(key), iv)
  const ct = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(value), "utf8")), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, tag, ct]).toString("base64")
}

/**
 * Open + authenticate a value sealed by `sealBundle`, parsed as `T`. Returns
 * null on any failure (wrong key, GCM tamper, malformed base64, JSON parse
 * error) so a forged or corrupt bundle is treated as "no usable bundle" rather
 * than trusted. The caller is responsible for validating the decoded shape.
 */
export function openBundle<T>(key: Uint8Array, sealed: string): T | null {
  try {
    const raw = Buffer.from(sealed, "base64")
    if (raw.length < IV_BYTES + TAG_BYTES) return null
    const iv = raw.subarray(0, IV_BYTES)
    const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES)
    const ct = raw.subarray(IV_BYTES + TAG_BYTES)
    const decipher = createDecipheriv(GCM, asKey(key), iv)
    decipher.setAuthTag(tag)
    const pt = Buffer.concat([decipher.update(ct), decipher.final()])
    return JSON.parse(pt.toString("utf8")) as T
  } catch {
    return null
  }
}

export type OverwriteDecision = "proceed" | "refused-older" | "refused-less-complete"

/**
 * R14 clobber-guard. Completeness wins over recency; among equal completeness,
 * a strictly-newer candidate wins. A freshly-restored device is all-inactive
 * (complete=false), so it cannot replace a complete archive — without needing a
 * permanent per-installation lock. Cross-device last-writer-win within the same
 * completeness/recency tier remains an accepted PoC boundary (no iCloud CAS).
 */
export function decideOverwrite(
  existing: SidecarPayload | null,
  candidate: Pick<SidecarPayload, "exportedAtNs" | "complete">,
): OverwriteDecision {
  if (!existing) return "proceed"
  if (candidate.complete && !existing.complete) return "proceed"
  if (existing.complete && !candidate.complete) return "refused-less-complete"
  if (candidate.exportedAtNs <= existing.exportedAtNs) return "refused-older"
  return "proceed"
}
