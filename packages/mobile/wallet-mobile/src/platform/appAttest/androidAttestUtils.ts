/**
 * Utility functions for the Android attestation envelope produced by the
 * Kotlin AppAttest module (Keystore key attestation + Play Integrity).
 * The envelope's integrity token is verified server-side by the fees
 * service; the cert chain is proven in-circuit (app_attest_chain_android).
 */

import { AsnParser } from "@peculiar/asn1-schema"
import { Certificate } from "@peculiar/asn1-x509"
import { getPublicKeyCoordinates, getTbsBytes, zeroPad } from "./appAttestUtils"
import {
  ANDROID_CREDENTIAL_TBS_MAX_LEN,
  ANDROID_INTERMEDIATE_TBS_MAX_LEN,
  ANDROID_ROOT_KEY_BYTES,
  CLIENT_DATA_MAX_LEN,
} from "./appAttestConstants"

export interface AndroidAttestationEnvelope {
  format: "android-play-integrity-keystore"
  keyId: string
  /** b64, 32 bytes — the Poseidon2-packed client_data hash the hardware key signed */
  clientDataHash: string
  /** b64, raw 64-byte ECDSA r||s (low-S) over clientDataHash */
  signature: string
  /** Encrypted Play Integrity token (opaque; decrypted server-side) */
  integrityToken: string
  keyAttestation: {
    publicKey: string
    /** b64 DER certs, leaf first, Google root last */
    certificates: string[]
  }
}

export interface AndroidAssertionEnvelope {
  format: "android-keystore-assertion"
  keyId: string
  clientDataHash: string
  signature: string
}

function b64ToBytes(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
}

/**
 * Detect whether an attestKey() result is the Android JSON envelope
 * (vs the iOS CBOR attestation object, which never starts with '{').
 */
export function isAndroidAttestation(attestationB64: string): boolean {
  return atob(attestationB64.slice(0, 4)).startsWith("{")
}

export function parseAndroidAttestation(attestationB64: string): AndroidAttestationEnvelope {
  const envelope = JSON.parse(atob(attestationB64)) as AndroidAttestationEnvelope
  if (envelope.format !== "android-play-integrity-keystore") {
    throw new Error(`Unexpected Android attestation format: ${envelope.format}`)
  }
  if (!envelope.integrityToken || !envelope.keyAttestation?.certificates?.length) {
    throw new Error("Android attestation envelope missing integrity token or cert chain")
  }
  return envelope
}

export function getAndroidCertificateChain(envelope: AndroidAttestationEnvelope): Uint8Array[] {
  return envelope.keyAttestation.certificates.map(b64ToBytes)
}

export interface AndroidVerifyResult {
  ok: boolean
  verdict?: {
    appRecognition: string
    deviceRecognition: string[]
    packageName: string
    environment: "production" | "development"
  }
  error?: string
  detail?: string
}

/**
 * Server-side enrollment gate: the fees service decrypts the Play Integrity
 * token, enforces verdicts + nonce binding, and checks the Keystore cert
 * chain against Google's attestation revocation blacklist. On-chain trust
 * does not depend on this call — it exists to refuse enrollment on devices
 * Google flags — so callers should treat a failure as fatal for enrollment.
 */
export async function verifyAndroidAttestation(
  envelope: AndroidAttestationEnvelope,
  feesServiceUrl: string,
): Promise<AndroidVerifyResult> {
  const res = await fetch(`${feesServiceUrl.replace(/\/$/, "")}/attestation/android/verify-token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      token: envelope.integrityToken,
      certificateChain: envelope.keyAttestation.certificates,
      clientDataHash: envelope.clientDataHash,
      signature: envelope.signature,
    }),
  })

  const body = (await res.json().catch(() => ({}))) as AndroidVerifyResult
  if (!res.ok) {
    return { ok: false, error: body.error ?? `HTTP ${res.status}`, detail: body.detail }
  }
  return { ...body, ok: body.ok === true }
}

/**
 * Thrown when the Keystore chain doesn't match the shape the circuit supports
 * (exactly 3 certs: P-256 leaf, P-256 intermediate, RSA-4096 root). Real
 * devices often produce 4-cert chains — those fall back to non-sponsored fees.
 */
export class AndroidChainShapeUnsupportedError extends Error {
  constructor(detail: string) {
    super(`Android attestation chain unsupported: ${detail}`)
    this.name = "AndroidChainShapeUnsupportedError"
  }
}

const P256_N = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551")

function bytesToBigInt(bytes: Uint8Array): bigint {
  let v = 0n
  for (const b of bytes) v = (v << 8n) | BigInt(b)
  return v
}

function bigIntToBytes(v: bigint, len: number): Uint8Array {
  const out = new Uint8Array(len)
  for (let i = len - 1; i >= 0; i--) {
    out[i] = Number(v & 0xffn)
    v >>= 8n
  }
  if (v !== 0n) throw new Error(`Value does not fit in ${len} bytes`)
  return out
}

/** Minimal DER TLV reader. Returns content bounds of the element at `offset`. */
function readDer(
  data: Uint8Array,
  offset: number,
): { tag: number; contentStart: number; contentLen: number } {
  const tag = data[offset]!
  let o = offset + 1
  let len = data[o++]!
  if (len & 0x80) {
    const n = len & 0x7f
    len = 0
    for (let i = 0; i < n; i++) len = (len << 8) | data[o++]!
  }
  return { tag, contentStart: o, contentLen: len }
}

/** Parse the RSA modulus + exponent from a cert's SPKI (RSAPublicKey SEQUENCE). */
function getRsaPublicKey(certDer: Uint8Array): { modulus: Uint8Array; exponent: bigint } {
  const cert = AsnParser.parse(certDer, Certificate)
  const spk = new Uint8Array(cert.tbsCertificate.subjectPublicKeyInfo.subjectPublicKey)
  const seq = readDer(spk, 0)
  if (seq.tag !== 0x30) throw new Error("RSA SPKI: expected SEQUENCE")
  const mod = readDer(spk, seq.contentStart)
  if (mod.tag !== 0x02) throw new Error("RSA SPKI: expected INTEGER modulus")
  let modulus = spk.slice(mod.contentStart, mod.contentStart + mod.contentLen)
  while (modulus.length > 1 && modulus[0] === 0) modulus = modulus.slice(1)
  const exp = readDer(spk, mod.contentStart + mod.contentLen)
  if (exp.tag !== 0x02) throw new Error("RSA SPKI: expected INTEGER exponent")
  const exponent = bytesToBigInt(spk.slice(exp.contentStart, exp.contentStart + exp.contentLen))
  return { modulus, exponent }
}

/**
 * Barrett reduction parameter for the circuit's noir-bignum RSA verify:
 * floor(2^(2k+4) / modulus), k = modulus bit length, serialized big-endian
 * into modulus_len + 1 bytes (matches zkpassport redcLimbs).
 */
export function computeBarrettRedcParam(modulusBytes: Uint8Array): Uint8Array {
  const modulus = bytesToBigInt(modulusBytes)
  const k = modulus.toString(2).length
  const redc = (1n << BigInt(2 * k + 4)) / modulus
  return bigIntToBytes(redc, modulusBytes.length + 1)
}

/** Raw RSA signature bytes from a cert's signatureValue BIT STRING, left-padded to keyBytes. */
function getRsaSignatureBytes(certDer: Uint8Array, keyBytes: number): Uint8Array {
  const cert = AsnParser.parse(certDer, Certificate)
  let sig = new Uint8Array(cert.signatureValue)
  while (sig.length > keyBytes && sig[0] === 0) sig = sig.slice(1)
  if (sig.length > keyBytes) {
    throw new Error(`RSA signature is ${sig.length} bytes, expected <= ${keyBytes}`)
  }
  const out = new Uint8Array(keyBytes)
  out.set(sig, keyBytes - sig.length)
  return out
}

function leftPad32(bytes: Uint8Array): Uint8Array {
  let b = bytes
  while (b.length > 32 && b[0] === 0) b = b.slice(1)
  if (b.length > 32) throw new Error("ECDSA component exceeds 32 bytes")
  const out = new Uint8Array(32)
  out.set(b, 32 - b.length)
  return out
}

/** Normalize a raw 64-byte P-256 r||s signature to low-S form. */
function normalizeLowSP256(sig: Uint8Array): Uint8Array {
  if (sig.length !== 64) {
    throw new Error(`P-256 signature must be 64 bytes, got ${sig.length}`)
  }
  const s = bytesToBigInt(sig.subarray(32))
  if (s <= P256_N >> 1n) return sig
  const out = new Uint8Array(sig)
  out.set(bigIntToBytes(P256_N - s, 32), 32)
  return out
}

/** DER ECDSA signature from a cert's signatureValue → raw low-S r||s (64 bytes). */
function getP256CertSignature(certDer: Uint8Array): Uint8Array {
  const cert = AsnParser.parse(certDer, Certificate)
  const sigDer = new Uint8Array(cert.signatureValue)
  const offset = sigDer[0] === 0x00 ? 1 : 0
  const seq = readDer(sigDer, offset)
  if (seq.tag !== 0x30) throw new Error("ECDSA sig: expected SEQUENCE")
  const r = readDer(sigDer, seq.contentStart)
  if (r.tag !== 0x02) throw new Error("ECDSA sig: expected INTEGER r")
  const s = readDer(sigDer, r.contentStart + r.contentLen)
  if (s.tag !== 0x02) throw new Error("ECDSA sig: expected INTEGER s")
  const out = new Uint8Array(64)
  out.set(leftPad32(sigDer.slice(r.contentStart, r.contentStart + r.contentLen)), 0)
  out.set(leftPad32(sigDer.slice(s.contentStart, s.contentStart + s.contentLen)), 32)
  return normalizeLowSP256(out)
}

function getP256Coordinates(certDer: Uint8Array, label: string): Uint8Array {
  const [x, y] = getPublicKeyCoordinates(certDer)
  if (x.length !== 32) {
    throw new AndroidChainShapeUnsupportedError(`${label} certificate key is not P-256`)
  }
  const key = new Uint8Array(64)
  key.set(x, 0)
  key.set(y, 32)
  return key
}

/**
 * Build the app_attest_chain_android witness map from the Kotlin envelope.
 * Witness names must match circuits/app_attest_chain_android/src/main.nr.
 */
export function buildAndroidCircuitInputs(
  envelope: AndroidAttestationEnvelope,
  clientData: Uint8Array,
): { [key: string]: number[] } {
  const certs = getAndroidCertificateChain(envelope)
  if (certs.length !== 3) {
    throw new AndroidChainShapeUnsupportedError(`expected 3 certificates, got ${certs.length}`)
  }
  const [leafDer, intermediateDer, rootDer] = certs as [Uint8Array, Uint8Array, Uint8Array]

  const root = getRsaPublicKey(rootDer)
  if (root.modulus.length !== ANDROID_ROOT_KEY_BYTES) {
    throw new AndroidChainShapeUnsupportedError(
      `root modulus is ${root.modulus.length * 8} bits, expected RSA-4096`,
    )
  }
  if (root.exponent !== 65537n) {
    throw new AndroidChainShapeUnsupportedError(`root exponent ${root.exponent}, expected 65537`)
  }

  const intermediateTbs = getTbsBytes(intermediateDer)
  if (intermediateTbs.length > ANDROID_INTERMEDIATE_TBS_MAX_LEN) {
    throw new AndroidChainShapeUnsupportedError(
      `intermediate TBS is ${intermediateTbs.length} bytes (max ${ANDROID_INTERMEDIATE_TBS_MAX_LEN})`,
    )
  }
  const credentialTbs = getTbsBytes(leafDer)
  if (credentialTbs.length > ANDROID_CREDENTIAL_TBS_MAX_LEN) {
    throw new AndroidChainShapeUnsupportedError(
      `credential TBS is ${credentialTbs.length} bytes (max ${ANDROID_CREDENTIAL_TBS_MAX_LEN})`,
    )
  }

  const clientDataSig = normalizeLowSP256(b64ToBytes(envelope.signature))

  return {
    root_key: Array.from(root.modulus),
    root_key_redc_param: Array.from(computeBarrettRedcParam(root.modulus)),
    intermediate_key: Array.from(getP256Coordinates(intermediateDer, "intermediate")),
    intermediate_tbs: Array.from(zeroPad(intermediateTbs, ANDROID_INTERMEDIATE_TBS_MAX_LEN)),
    intermediate_sig: Array.from(getRsaSignatureBytes(intermediateDer, ANDROID_ROOT_KEY_BYTES)),
    credential_key: Array.from(getP256Coordinates(leafDer, "credential")),
    credential_tbs: Array.from(zeroPad(credentialTbs, ANDROID_CREDENTIAL_TBS_MAX_LEN)),
    credential_sig: Array.from(getP256CertSignature(leafDer)),
    client_data: Array.from(zeroPad(clientData, CLIENT_DATA_MAX_LEN)),
    client_data_sig: Array.from(clientDataSig),
  }
}
