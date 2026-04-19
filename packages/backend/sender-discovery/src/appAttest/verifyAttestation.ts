/**
 * verifyAttestation — App Attest attestation verification per
 * PRIVACY_REFACTOR_PLAN_V2.md Appendix B.3.
 *
 * Returns the attested public key + the detected environment tag on success.
 * The caller (§4.1 handler) is responsible for all DB writes.
 */

import { X509Certificate, createHash } from "node:crypto"
import { decode } from "cbor-x"
import {
  AAGUID_DEV,
  AAGUID_PROD,
  APPLE_APP_ATTEST_ROOT_CA_PEM,
  APPLE_CRED_CERT_EXTENSION_OID,
  ENV_PROD,
  ENV_SANDBOX,
  RP_ID_HASH,
  type AppAttestEnvironment,
} from "./constants.js"

export type AttestationVerdict =
  | {
      valid: true
      attestedPublicKey: Buffer
      environment: AppAttestEnvironment
      /** The original attestation blob bytes, persisted for §11.1 retrofit. */
      attestationObject: Buffer
    }
  | { valid: false; reason: AttestationFailureReason }

export type AttestationFailureReason =
  | "bad_attestation_cbor"
  | "bad_fmt"
  | "auth_data_too_short"
  | "rp_id_mismatch"
  | "sign_count_nonzero"
  | "aaguid_unknown"
  | "aaguid_wrong_environment"
  | "credential_id_mismatch"
  | "credential_public_key_mismatch"
  | "bad_credential_public_key"
  | "missing_cert_chain"
  | "bad_nonce_extension"
  | "nonce_mismatch"
  | "cert_chain_invalid"
  | "bad_leaf_public_key"

export interface VerifyAttestationOptions {
  /** Which environment this deployment accepts. Mismatched → `aaguid_wrong_environment`. */
  acceptedEnvironment: AppAttestEnvironment
  /** For overriding the Apple root in tests. */
  appleRootCaPem?: string
}

/**
 * @param attestationBase64  Base64 CBOR attestation blob as returned by
 *   `DCAppAttestService.attestKey` on iOS.
 * @param clientDataHash     32-byte SHA-256 built via `buildRegisterHash`.
 * @param appAttestKeyId     The canonical-Base64 string from §B.6. Its decoded
 *   bytes must match the credentialId inside authData.
 */
export function verifyAttestation(
  attestationBase64: string,
  clientDataHash: Buffer,
  appAttestKeyId: string,
  opts: VerifyAttestationOptions,
): AttestationVerdict {
  const attestationObject = Buffer.from(attestationBase64, "base64")

  // 1. CBOR-decode the blob.
  let decoded: unknown
  try {
    decoded = decode(attestationObject)
  } catch {
    return { valid: false, reason: "bad_attestation_cbor" }
  }
  if (!isAttestationObject(decoded)) {
    return { valid: false, reason: "bad_attestation_cbor" }
  }
  if (decoded.fmt !== "apple-appattest") {
    return { valid: false, reason: "bad_fmt" }
  }
  const x5c = decoded.attStmt.x5c
  if (!Array.isArray(x5c) || x5c.length < 2) {
    return { valid: false, reason: "missing_cert_chain" }
  }
  const authData = Buffer.from(decoded.authData)

  // 2. Parse authData.
  //    [0..31]   rpIdHash
  //    [32]      flags
  //    [33..36]  signCount (uint32 BE)
  //    [37..52]  aaguid (16 B)
  //    [53..54]  credentialIdLength (uint16 BE)
  //    [55..55+L] credentialId
  //    [55+L..]  credentialPublicKey (COSE_Key CBOR)
  if (authData.length < 55) {
    return { valid: false, reason: "auth_data_too_short" }
  }
  const rpIdHash = authData.subarray(0, 32)
  const signCount = authData.readUInt32BE(33)
  const aaguid = authData.subarray(37, 53)
  const credentialIdLength = authData.readUInt16BE(53)
  if (authData.length < 55 + credentialIdLength) {
    return { valid: false, reason: "auth_data_too_short" }
  }
  const credentialId = authData.subarray(55, 55 + credentialIdLength)
  const credentialPublicKeyCbor = authData.subarray(55 + credentialIdLength)

  // 3. rpIdHash.
  if (!rpIdHash.equals(RP_ID_HASH)) {
    return { valid: false, reason: "rp_id_mismatch" }
  }

  // 4. signCount must be 0 at attestation time.
  if (signCount !== 0) {
    return { valid: false, reason: "sign_count_nonzero" }
  }

  // 5. aaguid → environment. Reject if it doesn't match either; reject if it
  //    matches an environment this deployment doesn't accept.
  let detectedEnv: AppAttestEnvironment
  if (aaguid.equals(AAGUID_PROD)) {
    detectedEnv = ENV_PROD
  } else if (aaguid.equals(AAGUID_DEV)) {
    detectedEnv = ENV_SANDBOX
  } else {
    return { valid: false, reason: "aaguid_unknown" }
  }
  if (detectedEnv !== opts.acceptedEnvironment) {
    return { valid: false, reason: "aaguid_wrong_environment" }
  }

  // 6. credentialId matches Base64Decode(appAttestKeyId). Per §B.6, the key ID
  //    is standard Base64 (padding included) whose decoded bytes are the
  //    credentialId.
  let keyIdBytes: Buffer
  try {
    keyIdBytes = Buffer.from(appAttestKeyId, "base64")
  } catch {
    return { valid: false, reason: "credential_id_mismatch" }
  }
  if (!keyIdBytes.equals(credentialId)) {
    return { valid: false, reason: "credential_id_mismatch" }
  }

  // 7. Cert chain — leaf + intermediate + Apple root.
  let credCert: X509Certificate
  let caCert: X509Certificate
  try {
    credCert = new X509Certificate(Buffer.from(x5c[0]))
    caCert = new X509Certificate(Buffer.from(x5c[1]))
  } catch {
    return { valid: false, reason: "missing_cert_chain" }
  }
  const rootCert = new X509Certificate(opts.appleRootCaPem ?? APPLE_APP_ATTEST_ROOT_CA_PEM)
  if (!caCert.verify(rootCert.publicKey)) {
    return { valid: false, reason: "cert_chain_invalid" }
  }
  if (!credCert.verify(caCert.publicKey)) {
    return { valid: false, reason: "cert_chain_invalid" }
  }
  const now = new Date()
  for (const cert of [credCert, caCert, rootCert]) {
    if (new Date(cert.validFrom) > now || new Date(cert.validTo) < now) {
      return { valid: false, reason: "cert_chain_invalid" }
    }
  }

  // 8. compositeNonce = SHA256(authData || clientDataHash).
  const compositeNonce = createHash("sha256").update(authData).update(clientDataHash).digest()

  // 9. The leaf cert has extension OID 1.2.840.113635.100.8.2 whose value is
  //    a DER SEQUENCE{SEQUENCE{[1] EXPLICIT OCTET STRING}} wrapping compositeNonce.
  const extractedNonce = extractNonceExtension(credCert)
  if (!extractedNonce) {
    return { valid: false, reason: "bad_nonce_extension" }
  }
  if (!extractedNonce.equals(compositeNonce)) {
    return { valid: false, reason: "nonce_mismatch" }
  }

  // 10. Extract the leaf cert's public key as raw 65-byte uncompressed P-256.
  let attestedPublicKey: Buffer
  try {
    attestedPublicKey = extractP256UncompressedFromSpki(credCert)
  } catch {
    return { valid: false, reason: "bad_leaf_public_key" }
  }

  // 11. authData carries the credential public key as a COSE_Key CBOR map
  //     after the credentialId. Verify that key matches the leaf cert's
  //     subjectPublicKey — both should describe the same EC point, and a
  //     mismatch means the attestation is internally inconsistent.
  let credPublicKeyFromAuth: Buffer
  try {
    credPublicKeyFromAuth = extractP256UncompressedFromCoseKey(credentialPublicKeyCbor)
  } catch {
    return { valid: false, reason: "bad_credential_public_key" }
  }
  if (!credPublicKeyFromAuth.equals(attestedPublicKey)) {
    return { valid: false, reason: "credential_public_key_mismatch" }
  }

  return {
    valid: true,
    attestedPublicKey,
    environment: detectedEnv,
    attestationObject,
  }
}

// ── Types ───────────────────────────────────────────────────────────────────

interface AttestationObject {
  fmt: string
  attStmt: { x5c: Uint8Array[] | Buffer[] }
  authData: Uint8Array
}

function isAttestationObject(v: unknown): v is AttestationObject {
  if (!v || typeof v !== "object") return false
  const obj = v as Record<string, unknown>
  if (typeof obj.fmt !== "string") return false
  if (!obj.attStmt || typeof obj.attStmt !== "object") return false
  if (!("x5c" in (obj.attStmt as object))) return false
  if (!(obj.authData instanceof Uint8Array)) return false
  return true
}

// ── Cert / DER helpers ──────────────────────────────────────────────────────

/**
 * Extract the nonce bytes from the leaf cert's Apple-credential extension
 * (OID 1.2.840.113635.100.8.2). The structure is:
 *
 *   Extension ::= SEQUENCE {
 *     extnID     OBJECT IDENTIFIER,
 *     critical   BOOLEAN OPTIONAL,
 *     extnValue  OCTET STRING  -- wraps:
 *                  SEQUENCE {
 *                    SEQUENCE {
 *                      [1] EXPLICIT OCTET STRING  -- nonce bytes
 *                    }
 *                  }
 *   }
 */
function extractNonceExtension(cert: X509Certificate): Buffer | null {
  try {
    const certDer = cert.raw
    const oidDer = encodeOid(APPLE_CRED_CERT_EXTENSION_OID)
    const oidIdx = findBytes(certDer, oidDer)
    if (oidIdx < 0) return null

    let pos = oidIdx + oidDer.length

    // Optional critical BOOLEAN (tag 0x01, length 0x01, value 0x00|0xFF).
    if (certDer[pos] === 0x01) {
      pos += 3
    }

    // Outer OCTET STRING wrapping extnValue.
    if (certDer[pos] !== 0x04) return null
    pos++
    const outer = readAsn1Length(certDer, pos)
    pos += outer.bytesRead

    // First SEQUENCE.
    if (certDer[pos] !== 0x30) return null
    pos++
    const outerSeq = readAsn1Length(certDer, pos)
    pos += outerSeq.bytesRead

    // Inner SEQUENCE.
    if (certDer[pos] !== 0x30) return null
    pos++
    const innerSeq = readAsn1Length(certDer, pos)
    pos += innerSeq.bytesRead

    // [1] EXPLICIT tag (context-specific, constructed): 0xA1.
    if (certDer[pos] !== 0xa1) return null
    pos++
    const ctx = readAsn1Length(certDer, pos)
    pos += ctx.bytesRead

    // Inner OCTET STRING carrying the nonce.
    if (certDer[pos] !== 0x04) return null
    pos++
    const nonce = readAsn1Length(certDer, pos)
    pos += nonce.bytesRead

    return Buffer.from(certDer.subarray(pos, pos + nonce.length))
  } catch {
    return null
  }
}

function encodeOid(oid: string): Buffer {
  const parts = oid.split(".").map((p) => Number(p))
  const bytes: number[] = []
  bytes.push(40 * parts[0] + parts[1])
  for (let i = 2; i < parts.length; i++) {
    let val = parts[i]
    if (val < 128) {
      bytes.push(val)
    } else {
      const encoded: number[] = []
      encoded.push(val & 0x7f)
      val >>= 7
      while (val > 0) {
        encoded.push((val & 0x7f) | 0x80)
        val >>= 7
      }
      encoded.reverse()
      bytes.push(...encoded)
    }
  }
  return Buffer.from([0x06, bytes.length, ...bytes])
}

function findBytes(haystack: Uint8Array, needle: Buffer): number {
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer
    }
    return i
  }
  return -1
}

function readAsn1Length(buf: Uint8Array, pos: number): { length: number; bytesRead: number } {
  const first = buf[pos]
  if (first < 0x80) {
    return { length: first, bytesRead: 1 }
  }
  const numBytes = first & 0x7f
  let length = 0
  for (let i = 0; i < numBytes; i++) {
    length = (length << 8) | buf[pos + 1 + i]
  }
  return { length, bytesRead: 1 + numBytes }
}

/**
 * Extract a raw 65-byte uncompressed P-256 public key from an X.509 cert's
 * subjectPublicKey. Node's X509Certificate exposes the key as a KeyObject;
 * exporting to SPKI DER and slicing the trailing 65 bytes yields the raw form.
 */
function extractP256UncompressedFromSpki(cert: X509Certificate): Buffer {
  const spki = cert.publicKey.export({ type: "spki", format: "der" })
  const raw = spki.subarray(spki.length - 65)
  if (raw.length !== 65 || raw[0] !== 0x04) {
    throw new Error("leaf cert public key is not 65-byte uncompressed P-256")
  }
  return Buffer.from(raw)
}

/**
 * Extract a raw 65-byte uncompressed P-256 public key from a COSE_Key CBOR
 * map embedded in authData. For EC2 keys (kty=2) on P-256 (crv=1), the map
 * uses these integer keys (RFC 8152 / RFC 9052):
 *
 *   1  (kty) : 2 (EC2)
 *   3  (alg) : -7 (ES256)  — optional; not enforced here
 *   -1 (crv) : 1 (P-256)
 *   -2 (x)   : 32 bytes
 *   -3 (y)   : 32 bytes
 *
 * Returns `0x04 || x || y` (65 bytes).
 */
function extractP256UncompressedFromCoseKey(coseKeyCbor: Buffer): Buffer {
  const decoded: unknown = decode(coseKeyCbor)
  if (!(decoded instanceof Map)) {
    // cbor-x decodes integer-keyed CBOR maps to Map by default.
    throw new Error("COSE_Key must decode to a Map")
  }
  const kty = decoded.get(1)
  const crv = decoded.get(-1)
  const x = decoded.get(-2)
  const y = decoded.get(-3)
  if (kty !== 2) throw new Error(`unsupported kty: ${String(kty)}`)
  if (crv !== 1) throw new Error(`unsupported crv: ${String(crv)}`)
  if (!(x instanceof Uint8Array) || x.length !== 32) {
    throw new Error("x coordinate must be 32 bytes")
  }
  if (!(y instanceof Uint8Array) || y.length !== 32) {
    throw new Error("y coordinate must be 32 bytes")
  }
  return Buffer.concat([Buffer.from([0x04]), Buffer.from(x), Buffer.from(y)])
}
