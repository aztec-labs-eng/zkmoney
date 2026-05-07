/**
 * Utility functions for parsing Apple App Attest attestation objects.
 * Ported from zkpassport/zkpassport-mobile-app/src/services/facematch/
 */

import { AsnParser } from "@peculiar/asn1-schema"
import { Certificate } from "@peculiar/asn1-x509"
import { decode as cborDecode } from "cbor-x"
import {
  CLIENT_DATA_MAX_LEN,
  CLIENT_DATA_ASN1_HEADER_LEN,
  CLIENT_DATA_CONTENT_LEN,
  AUTH_DATA_MAX_LEN,
  INTERMEDIATE_TBS_MAX_LEN,
  CREDENTIAL_TBS_MAX_LEN,
  CLIENT_DATA_GRUMPKIN_PK_X_OFFSET,
  CLIENT_DATA_GRUMPKIN_PK_Y_OFFSET,
  CLIENT_DATA_TPK_M_X_OFFSET,
  CLIENT_DATA_TPK_M_Y_OFFSET,
  CLIENT_DATA_VERSION_OFFSET,
  CLIENT_DATA_VERSION,
  APPLE_ROOT_CA_P384_X,
  APPLE_ROOT_CA_P384_Y,
} from "./appAttestConstants"

/** Apple App Attest CBOR attestation object structure */
export interface AppleAttestationObject {
  fmt: string
  attStmt: {
    x5c: Uint8Array[] // [credentialCert, intermediateCert]
    receipt: Uint8Array
  }
  authData: Uint8Array
}

/**
 * Parse an Apple App Attest attestation object from base64-encoded CBOR.
 */
export function parseAppleKeyAttestation(attestationB64: string): AppleAttestationObject {
  const attestationBytes = Uint8Array.from(atob(attestationB64), (c) => c.charCodeAt(0))
  return cborDecode(attestationBytes) as AppleAttestationObject
}

/**
 * Zero-pad a byte array to a fixed length.
 */
export function zeroPad(data: Uint8Array, maxLen: number): Uint8Array {
  if (data.byteLength > maxLen) {
    throw new Error(`Data length ${data.byteLength} exceeds max ${maxLen}`)
  }
  const padded = new Uint8Array(maxLen)
  padded.set(data, 0)
  return padded
}

/**
 * Extract TBS (To-Be-Signed) bytes from a DER-encoded X.509 certificate.
 */
export function getTbsBytes(certDer: Uint8Array): Uint8Array {
  let offset = 0

  // Skip outer SEQUENCE tag (0x30)
  const outerTag = certDer[offset++]
  if (outerTag !== 0x30) {
    throw new Error("Invalid certificate format: expected SEQUENCE tag")
  }

  // Read outer SEQUENCE length
  const outerLength = certDer[offset++]!
  if (outerLength & 0x80) {
    const lenBytes = outerLength & 0x7f
    offset += lenBytes
  }

  // Now at TBS start
  const tbsStart = offset

  // Read TBS SEQUENCE tag
  const tbsTag = certDer[offset++]
  if (tbsTag !== 0x30) {
    throw new Error("Invalid TBS certificate format: expected SEQUENCE tag")
  }

  // Read TBS length
  const tbsLenByte = certDer[offset++]!
  let tbsContentLength = 0
  if (tbsLenByte & 0x80) {
    const numLenBytes = tbsLenByte & 0x7f
    for (let i = 0; i < numLenBytes; i++) {
      tbsContentLength = (tbsContentLength << 8) | certDer[offset++]!
    }
  } else {
    tbsContentLength = tbsLenByte
  }

  const tbsEnd = offset + tbsContentLength
  return certDer.slice(tbsStart, tbsEnd)
}

/**
 * Extract raw ECDSA signature bytes (r||s) from a DER-encoded certificate.
 * Handles DER integer encoding (strip leading zeros, pad to expected length).
 */
export function getSignatureBytesFromCertificate(der: Uint8Array): Uint8Array {
  const cert = AsnParser.parse(der, Certificate)
  const sigBytes = new Uint8Array(cert.signatureValue)
  return getSignatureBytes(sigBytes)
}

// P-384 curve order n (used for low-s normalization)
const P384_N = BigInt(
  "0xffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973",
)
const P384_N_HALF = P384_N >> 1n

/**
 * Convert DER-encoded ECDSA signature to raw r||s format.
 * P-384 signatures: 48+48 = 96 bytes.
 * Normalizes s to low-s form (s <= n/2) as required by the circuit's ECDSA verifier.
 */
function getSignatureBytes(sigDer: Uint8Array): Uint8Array {
  // Skip initial 0x00 byte if present (BIT STRING padding)
  let offset = 0
  if (sigDer[0] === 0x00) offset = 1

  // Parse SEQUENCE
  if (sigDer[offset] !== 0x30) {
    throw new Error("Invalid signature: expected SEQUENCE")
  }
  offset++ // skip tag
  // Skip length
  const seqLen = sigDer[offset++]!
  if (seqLen & 0x80) {
    offset += seqLen & 0x7f
  }

  // Parse r INTEGER
  if (sigDer[offset] !== 0x02) throw new Error("Invalid signature: expected INTEGER for r")
  offset++ // skip tag
  let rLen = sigDer[offset++]!
  const rBytes = sigDer.slice(offset, offset + rLen)
  offset += rLen

  // Parse s INTEGER
  if (sigDer[offset] !== 0x02) throw new Error("Invalid signature: expected INTEGER for s")
  offset++ // skip tag
  let sLen = sigDer[offset++]!
  const sBytes = sigDer.slice(offset, offset + sLen)

  // Determine component size (P-384 = 48 bytes)
  const componentSize = Math.max(rBytes.length, sBytes.length)
  const targetSize = componentSize <= 32 ? 32 : 48

  // Strip leading zeros and left-pad to target size
  const r = leftPadTo(stripLeadingZeros(rBytes), targetSize)
  let s = leftPadTo(stripLeadingZeros(sBytes), targetSize)

  // Normalize s to low-s form: if s > n/2, replace with n - s.
  // Real Apple certificates don't guarantee canonical (low-s) signatures,
  // but the circuit's ECDSA verifier requires it.
  if (targetSize === 48) {
    s = normalizeLowS(s, P384_N, P384_N_HALF)
  }

  const result = new Uint8Array(targetSize * 2)
  result.set(r, 0)
  result.set(s, targetSize)
  return result
}

/**
 * If s > nHalf, return (n - s) as big-endian bytes. Otherwise return s unchanged.
 */
function normalizeLowS(sBytes: Uint8Array, n: bigint, nHalf: bigint): Uint8Array {
  let sVal = BigInt(0)
  for (const b of sBytes) {
    sVal = (sVal << 8n) | BigInt(b)
  }
  if (sVal > nHalf) {
    sVal = n - sVal
  }
  const out = new Uint8Array(sBytes.length)
  let v = sVal
  for (let i = out.length - 1; i >= 0; i--) {
    out[i] = Number(v & 0xffn)
    v >>= 8n
  }
  return out
}

function stripLeadingZeros(bytes: Uint8Array): Uint8Array {
  let start = 0
  while (start < bytes.length - 1 && bytes[start] === 0) start++
  return bytes.slice(start)
}

function leftPadTo(bytes: Uint8Array, targetLen: number): Uint8Array {
  if (bytes.length >= targetLen) return bytes.slice(bytes.length - targetLen)
  const padded = new Uint8Array(targetLen)
  padded.set(bytes, targetLen - bytes.length)
  return padded
}

/**
 * Extract P-384 or P-256 public key coordinates from a DER-encoded certificate.
 * Returns [x, y] coordinate byte arrays.
 */
export function getPublicKeyCoordinates(der: Uint8Array): [Uint8Array, Uint8Array] {
  const cert = AsnParser.parse(der, Certificate)
  const pubKeyBytes = new Uint8Array(cert.tbsCertificate.subjectPublicKeyInfo.subjectPublicKey)

  if (pubKeyBytes.length === 0) {
    throw new Error("Certificate public key is empty")
  }
  if (pubKeyBytes[0] !== 0x04) {
    throw new Error("Certificate public key is not in uncompressed format")
  }

  if (pubKeyBytes.length === 97) {
    // P-384: 48 bytes each
    return [pubKeyBytes.slice(1, 49), pubKeyBytes.slice(49, 97)]
  } else if (pubKeyBytes.length === 65) {
    // P-256: 32 bytes each
    return [pubKeyBytes.slice(1, 33), pubKeyBytes.slice(33, 65)]
  } else {
    throw new Error(
      `Expected P-256 (65 bytes) or P-384 (97 bytes) public key, got ${pubKeyBytes.length} bytes`,
    )
  }
}

/**
 * Build the client_data with Grumpkin and tagging pubkeys embedded, wrapped in ASN.1 SEQUENCE.
 *
 * The circuit's nonce verification uses unsafe_get_asn1_element_length to parse
 * client_data length, so it MUST be ASN.1 wrapped.
 *
 * Inner content layout:
 *   [0..31]  grumpkin_pk_x (32 bytes, big-endian)
 *   [32..63] grumpkin_pk_y (32 bytes, big-endian)
 *   [64..95] tpk_m_x (32 bytes, big-endian)
 *   [96..127] tpk_m_y (32 bytes, big-endian)
 *   [128..131] version (u32 big-endian)
 *
 * Wrapped as: SEQUENCE tag (0x30) + long-form length (0x81 0x84) + content.
 *
 * Padded to CLIENT_DATA_MAX_LEN (169 bytes).
 */
export function buildClientData(
  grumpkinPkX: Uint8Array,
  grumpkinPkY: Uint8Array,
  tpkMX: Uint8Array,
  tpkMY: Uint8Array,
): Uint8Array {
  assertCoordinateLength(grumpkinPkX, "Grumpkin public key X")
  assertCoordinateLength(grumpkinPkY, "Grumpkin public key Y")
  assertCoordinateLength(tpkMX, "Tagging public key X")
  assertCoordinateLength(tpkMY, "Tagging public key Y")

  if (CLIENT_DATA_ASN1_HEADER_LEN + CLIENT_DATA_CONTENT_LEN > CLIENT_DATA_MAX_LEN) {
    throw new Error("client_data DER length exceeds circuit max")
  }

  const clientData = new Uint8Array(CLIENT_DATA_MAX_LEN)
  clientData[0] = 0x30
  clientData[1] = 0x81
  clientData[2] = CLIENT_DATA_CONTENT_LEN
  clientData.set(grumpkinPkX, CLIENT_DATA_GRUMPKIN_PK_X_OFFSET)
  clientData.set(grumpkinPkY, CLIENT_DATA_GRUMPKIN_PK_Y_OFFSET)
  clientData.set(tpkMX, CLIENT_DATA_TPK_M_X_OFFSET)
  clientData.set(tpkMY, CLIENT_DATA_TPK_M_Y_OFFSET)
  clientData[CLIENT_DATA_VERSION_OFFSET] = 0x00
  clientData[CLIENT_DATA_VERSION_OFFSET + 1] = 0x00
  clientData[CLIENT_DATA_VERSION_OFFSET + 2] = 0x00
  clientData[CLIENT_DATA_VERSION_OFFSET + 3] = CLIENT_DATA_VERSION
  return clientData
}

function assertCoordinateLength(bytes: Uint8Array, label: string) {
  if (bytes.length !== 32) {
    throw new Error(`${label} must be 32 bytes`)
  }
}

/**
 * Parse an ASN.1 DER element length and return total TLV length.
 */
export function getAsn1ElementLength(data: Uint8Array): number {
  if (data.length < 2) {
    throw new Error("ASN.1 element too short")
  }
  let offset = 1
  const lengthByte = data[offset++]!

  let contentLength: number
  if ((lengthByte & 0x80) === 0) {
    contentLength = lengthByte
  } else {
    const numLengthBytes = lengthByte & 0x7f
    if (numLengthBytes === 0 || numLengthBytes > 4 || offset + numLengthBytes > data.length) {
      throw new Error("Invalid ASN.1 length")
    }
    contentLength = 0
    for (let i = 0; i < numLengthBytes; i++) {
      contentLength = (contentLength << 8) | data[offset++]!
    }
  }

  const totalLength = offset + contentLength
  if (totalLength > data.length) {
    throw new Error("ASN.1 length exceeds data length")
  }
  return totalLength
}

/**
 * Build the full set of circuit inputs from a parsed Apple attestation.
 */
export function buildCircuitInputs(attestation: AppleAttestationObject, clientData: Uint8Array) {
  const [credentialDer, intermediateDer] = attestation.attStmt.x5c
  if (!credentialDer || !intermediateDer) {
    throw new Error("Missing certificates in attestation")
  }

  // Extract intermediate cert data
  const [intermediateKeyX, intermediateKeyY] = getPublicKeyCoordinates(intermediateDer)
  const intermediateTbs = getTbsBytes(intermediateDer)
  const intermediateSig = getSignatureBytesFromCertificate(intermediateDer)

  // Extract credential cert data
  const credentialTbs = getTbsBytes(credentialDer)
  const credentialSig = getSignatureBytesFromCertificate(credentialDer)

  return {
    apple_root_key_x: Array.from(APPLE_ROOT_CA_P384_X),
    apple_root_key_y: Array.from(APPLE_ROOT_CA_P384_Y),
    intermediate_key_x: Array.from(intermediateKeyX),
    intermediate_key_y: Array.from(intermediateKeyY),
    intermediate_tbs: Array.from(zeroPad(intermediateTbs, INTERMEDIATE_TBS_MAX_LEN)),
    intermediate_sig: Array.from(intermediateSig),
    credential_tbs: Array.from(zeroPad(credentialTbs, CREDENTIAL_TBS_MAX_LEN)),
    credential_sig: Array.from(credentialSig),
    auth_data: Array.from(zeroPad(attestation.authData, AUTH_DATA_MAX_LEN)),
    client_data: Array.from(zeroPad(clientData, CLIENT_DATA_MAX_LEN)),
  }
}
