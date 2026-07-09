#!/usr/bin/env node
/**
 * Generate App Attest certificate chain test fixtures for the app_attest_chain circuit.
 *
 * Creates synthetic Apple-style cert chains with P-384 root & intermediate CA keys,
 * a P-256 credential key, nonce binding via auth_data + client_data, and
 * Grumpkin/tagging-key commitments.
 *
 * Produces JSON fixture files in test/cert-chain/
 *
 * Usage (from packages/sdk): npx tsx scripts/generate-cert-chain-fixtures.mjs
 */

import { p384 } from "@noble/curves/p384"
import { p256 } from "@noble/curves/p256"
import { sha256 } from "@noble/hashes/sha256"
import { sha384 } from "@noble/hashes/sha512"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { deriveKeys } from "@aztec/stdlib/keys"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { writeFileSync, mkdirSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = join(__dirname, "..", "..")
const outputDir = join(root, "test", "fixtures", "cert-chain")
mkdirSync(outputDir, { recursive: true })

// ============================================================================
// Deterministic seed keys (hardcoded for reproducibility)
// ============================================================================

// Root CA P-384 private key (48 bytes, must be < P-384 order)
const ROOT_PRIVATE_KEY = new Uint8Array([
  0x00, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09,
  0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19,
  0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x29,
])

// Intermediate CA P-384 private key
const INTERMEDIATE_PRIVATE_KEY = new Uint8Array([
  0x00, 0xca, 0xfe, 0xba, 0xbe, 0xde, 0xad, 0xbe, 0xef, 0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd,
  0xef, 0xfe, 0xdc, 0xba, 0x98, 0x76, 0x54, 0x32, 0x10, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77,
  0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0xa0, 0xb0,
])

// Credential P-256 private key (32 bytes)
const P256_PRIVATE_KEY = new Uint8Array([
  0x0b, 0x9b, 0x3a, 0xde, 0xe6, 0xb3, 0xd8, 0x1b, 0x28, 0xa0, 0x88, 0x6b, 0x2a, 0x84, 0x15, 0xc7,
  0xda, 0x31, 0x29, 0x1a, 0x5e, 0x96, 0xbb, 0x7a, 0x56, 0x63, 0x9e, 0x17, 0x7d, 0x30, 0x1b, 0xeb,
])

// ============================================================================
// ASN.1 DER builder helpers
// ============================================================================

function buildLength(len) {
  if (len < 128) return [len]
  const bytes = []
  let tmp = len
  while (tmp > 0) {
    bytes.unshift(tmp & 0xff)
    tmp >>= 8
  }
  return [0x80 | bytes.length, ...bytes]
}

function buildTag(tag, content) {
  return [tag, ...buildLength(content.length), ...content]
}

function buildSequence(content) {
  return buildTag(0x30, content)
}

function buildInteger(value) {
  // Ensure minimal positive encoding
  if (typeof value === "number") {
    const bytes = []
    let tmp = value
    if (tmp === 0) return buildTag(0x02, [0x00])
    while (tmp > 0) {
      bytes.unshift(tmp & 0xff)
      tmp >>= 8
    }
    // Add leading zero if high bit set (to keep positive)
    if (bytes[0] & 0x80) bytes.unshift(0x00)
    return buildTag(0x02, bytes)
  }
  // Uint8Array
  const arr = Array.from(value)
  if (arr[0] & 0x80) arr.unshift(0x00)
  return buildTag(0x02, arr)
}

function buildOID(oidBytes) {
  return buildTag(0x06, Array.from(oidBytes))
}

function buildUTF8String(str) {
  return buildTag(0x0c, Array.from(new TextEncoder().encode(str)))
}

function buildBitString(content) {
  // 0x00 = no unused bits
  return buildTag(0x03, [0x00, ...content])
}

function buildOctetString(content) {
  return buildTag(0x04, content)
}

function buildExplicit(tagNum, content) {
  return buildTag(0xa0 | tagNum, content)
}

function buildUTCTime(dateStr) {
  // dateStr like "260101000000Z"
  return buildTag(0x17, Array.from(new TextEncoder().encode(dateStr)))
}

// OID bytes
const OID_ECDSA_SHA384 = [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x03] // 1.2.840.10045.4.3.3
const OID_ECDSA_SHA256 = [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02] // 1.2.840.10045.4.3.2
const OID_EC_PUBLIC_KEY = [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01] // 1.2.840.10045.2.1
const OID_SECP384R1 = [0x2b, 0x81, 0x04, 0x00, 0x22] // 1.3.132.0.34
const OID_SECP256R1 = [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07] // 1.2.840.10045.3.1.7
const OID_APPLE_NONCE = [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x63, 0x64, 0x08, 0x02] // 1.2.840.113635.100.8.2

// AAGUID constants
const AAGUID_DEVELOPMENT = [
  0x61, 0x70, 0x70, 0x61, 0x74, 0x74, 0x65, 0x73, 0x74, 0x64, 0x65, 0x76, 0x65, 0x6c, 0x6f, 0x70,
] // "appattestdevelop"

const AAGUID_PRODUCTION = [
  0x61, 0x70, 0x70, 0x61, 0x74, 0x74, 0x65, 0x73, 0x74, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
] // "appattest\0..."

// ============================================================================
// Key generation
// ============================================================================

function getP384PublicKey(privateKey) {
  const point = p384.getPublicKey(privateKey, false) // uncompressed: 04 || x(48) || y(48)
  return {
    x: Array.from(point.subarray(1, 49)),
    y: Array.from(point.subarray(49, 97)),
  }
}

function getP256PublicKey(privateKey) {
  const point = p256.getPublicKey(privateKey, false) // 04 || x(32) || y(32)
  return {
    x: Array.from(point.subarray(1, 33)),
    y: Array.from(point.subarray(33, 65)),
  }
}

// ============================================================================
// Poseidon2 helpers (matching Noir's Poseidon2::hash)
// ============================================================================

// Dynamically import @zkpassport/poseidon2 (ESM)
const { poseidon2Hash } = await import("@zkpassport/poseidon2")

// DomainSeparator.SINGLE_PUBLIC_KEY_HASH — tpk_m_hash = Poseidon2([sep, x, y]), matching
// @aztec/stdlib hashPublicKey and the circuit's extract_public_values.
const TPK_M_HASH_DOM_SEP = 3452068255n

/**
 * Pack bytes into 31-byte little-endian field elements, matching Noir's poseidon2_hash_packed.
 * Each chunk: field_val = sum(byte[i*31+j] * 256^j for j=0..30)
 */
function packBytesToFields(data, dataLen) {
  const FIELDS_NEEDED = Math.ceil(data.length / 31)
  const fields = []
  for (let i = 0; i < FIELDS_NEEDED; i++) {
    let fieldVal = 0n
    for (let j = 0; j < 31; j++) {
      const byteIdx = i * 31 + j
      if (byteIdx < dataLen) {
        fieldVal += BigInt(data[byteIdx]) * 256n ** BigInt(j)
      }
    }
    fields.push(fieldVal)
  }
  return fields
}

/**
 * Replicate Noir's poseidon2_hash_packed(data, data_len).
 * poseidon2Hash from @zkpassport/poseidon2 uses IV = (input.length << 64),
 * which matches Noir's Poseidon2::hash(fields, FIELDS_NEEDED) when FIELDS_NEEDED == fields.length.
 */
function poseidon2HashPacked(data, dataLen) {
  const fields = packBytesToFields(data, dataLen)
  return poseidon2Hash(fields)
}

/**
 * Convert 32 big-endian bytes to a field element (matching Noir's bytes_to_field).
 */
function bytesToFieldBE(bytes) {
  let result = 0n
  for (let i = 0; i < 32; i++) {
    result = result * 256n + BigInt(bytes[i])
  }
  return result
}

/**
 * Convert a bigint field element to 32-byte big-endian array.
 */
function fieldToBytesBE(field) {
  const bytes = new Uint8Array(32)
  let tmp = field
  for (let i = 31; i >= 0; i--) {
    bytes[i] = Number(tmp & 0xffn)
    tmp >>= 8n
  }
  return bytes
}

function fieldToHex(field) {
  return "0x" + field.toString(16).padStart(64, "0")
}

// ============================================================================
// TBS certificate builders
// ============================================================================

function buildSubjectPublicKeyInfo(pkBytes, curveOid) {
  // SubjectPublicKeyInfo = SEQUENCE { algorithm, subjectPublicKey }
  // algorithm = SEQUENCE { ecPublicKey OID, curve OID }
  const algorithm = buildSequence([...buildOID(OID_EC_PUBLIC_KEY), ...buildOID(curveOid)])
  // subjectPublicKey = BIT STRING { 0x04 || x || y }
  const pubKeyBitString = buildBitString([0x04, ...pkBytes])
  return buildSequence([...algorithm, ...pubKeyBitString])
}

/**
 * Build a minimal TBS certificate for the intermediate CA.
 * Algorithm: ecdsa-with-SHA384 (P-384 key)
 */
function buildIntermediateTBS(intermediateKey) {
  const pkBytes = [...intermediateKey.x, ...intermediateKey.y] // 96 bytes

  const version = buildExplicit(0, [
    ...buildInteger(2), // v3
  ])
  const serial = buildInteger(1)
  const signatureAlgorithm = buildSequence([...buildOID(OID_ECDSA_SHA384)])
  const issuer = buildSequence([
    ...buildSequence([
      ...buildSequence([
        ...buildOID([0x55, 0x04, 0x03]), // CN
        ...buildUTF8String("Apple Root CA"),
      ]),
    ]),
  ])
  const validity = buildSequence([
    ...buildUTCTime("250101000000Z"),
    ...buildUTCTime("350101000000Z"),
  ])
  const subject = buildSequence([
    ...buildSequence([
      ...buildSequence([
        ...buildOID([0x55, 0x04, 0x03]), // CN
        ...buildUTF8String("Apple App Attest CA"),
      ]),
    ]),
  ])
  const spki = buildSubjectPublicKeyInfo(pkBytes, OID_SECP384R1)

  const tbsContent = [
    ...version,
    ...serial,
    ...signatureAlgorithm,
    ...issuer,
    ...validity,
    ...subject,
    ...spki,
  ]
  return buildSequence(tbsContent)
}

/**
 * Build a minimal TBS certificate for the credential cert.
 * Algorithm: ecdsa-with-SHA256 (P-256 key)
 * Includes Apple nonce extension.
 */
function buildCredentialTBS(credentialKey, nonce) {
  const pkBytes = [...credentialKey.x, ...credentialKey.y] // 64 bytes

  const version = buildExplicit(0, [
    ...buildInteger(2), // v3
  ])
  const serial = buildInteger(2)
  const signatureAlgorithm = buildSequence([...buildOID(OID_ECDSA_SHA256)])
  const issuer = buildSequence([
    ...buildSequence([
      ...buildSequence([
        ...buildOID([0x55, 0x04, 0x03]), // CN
        ...buildUTF8String("Apple App Attest CA"),
      ]),
    ]),
  ])
  const validity = buildSequence([
    ...buildUTCTime("250601000000Z"),
    ...buildUTCTime("350601000000Z"),
  ])
  const subject = buildSequence([
    ...buildSequence([
      ...buildSequence([
        ...buildOID([0x55, 0x04, 0x03]), // CN
        ...buildUTF8String("Credential Certificate"),
      ]),
    ]),
  ])
  const spki = buildSubjectPublicKeyInfo(pkBytes, OID_SECP256R1)

  // Extensions with Apple nonce
  // OID is 11 bytes: 06 09 2a 86 48 86 f7 63 64 08 02
  // After OID, circuit searches tbs[oid_offset + 11 + i] for i in 0..10 looking for 04 20
  // With our structure: OID (11 bytes), then OCTET STRING 04 <len> { OCTET STRING 04 20 { nonce } }
  // At oid_offset + 11 we have: 04 22 04 20 <nonce>
  // So at i=2 it finds 04 20 and reads nonce at oid_offset + 11 + 2 + 2

  const nonceExtension = buildSequence([
    ...buildOID(OID_APPLE_NONCE),
    ...buildOctetString([
      ...buildOctetString(Array.from(nonce)), // inner: 04 20 <32 bytes>
    ]),
  ])

  const extensions = buildExplicit(3, [...buildSequence([...nonceExtension])])

  const tbsContent = [
    ...version,
    ...serial,
    ...signatureAlgorithm,
    ...issuer,
    ...validity,
    ...subject,
    ...spki,
    ...extensions,
  ]
  return buildSequence(tbsContent)
}

// ============================================================================
// Auth data builder
// ============================================================================

/**
 * Build authenticator data matching the circuit's unsafe_calculate_auth_data_length parser.
 *
 * Layout:
 *   0..32:    rpIdHash (SHA-256 of RP ID)
 *   32:       flags (0x41 = UP + AT)
 *   33..37:   signCount (big-endian u32)
 *   37..53:   AAGUID (16 bytes)
 *   53..55:   credentialIdLength (big-endian u16)
 *   55..87:   credentialId (32 bytes)
 *   87..164:  CBOR COSE_Key (77 bytes)
 *   Total:    164 bytes actual, padded to 180
 */
function buildAuthData(credentialKey, aaguid) {
  const rpIdHash = sha256(new TextEncoder().encode("YL5MS3Z639.xyz.obsidion.mobile"))
  const flags = 0x41 // UP=1, AT=1
  const signCount = [0x00, 0x00, 0x00, 0x00]
  const credentialIdLength = [0x00, 0x20] // 32
  const credentialId = new Uint8Array(32) // deterministic zeros
  for (let i = 0; i < 32; i++) credentialId[i] = (i * 7 + 3) & 0xff

  // CBOR COSE_Key: map(5) = a5
  //   1: 2 (kty=EC2)        01 02
  //   3: -7 (alg=ES256)     03 26
  //   -1: 1 (crv=P-256)     20 01
  //   -2: h'<x>'            21 58 20 <32 bytes>
  //   -3: h'<y>'            22 58 20 <32 bytes>
  // Total: 1 + 2 + 2 + 2 + 35 + 35 = 77 bytes
  const cborCoseKey = [
    0xa5,
    0x01,
    0x02, // kty: EC2
    0x03,
    0x26, // alg: ES256 (-7)
    0x20,
    0x01, // crv: P-256 (1)
    0x21,
    0x58,
    0x20,
    ...credentialKey.x, // x coord
    0x22,
    0x58,
    0x20,
    ...credentialKey.y, // y coord
  ]

  const authDataActual = [
    ...rpIdHash,
    flags,
    ...signCount,
    ...aaguid,
    ...credentialIdLength,
    ...credentialId,
    ...cborCoseKey,
  ]

  // Verify expected length
  const expectedLen = 32 + 1 + 4 + 16 + 2 + 32 + 77 // = 164
  if (authDataActual.length !== expectedLen) {
    throw new Error(
      `Auth data length mismatch: got ${authDataActual.length}, expected ${expectedLen}`,
    )
  }

  // Pad to 180
  const authData = new Uint8Array(180)
  authData.set(authDataActual)
  return { authData: Array.from(authData), authDataLen: expectedLen }
}

// ============================================================================
// Client data builder
// ============================================================================

/**
 * Build client data with Grumpkin and tagging pubkeys embedded.
 *
 * Layout:
 *   [0..2]     ASN.1 SEQUENCE header: 0x30 0x81 0x84
 *   [3..34]    grumpkin_pk_x (32 bytes, big-endian Field)
 *   [35..66]   grumpkin_pk_y (32 bytes, big-endian Field)
 *   [67..98]   tpk_m_x (32 bytes, big-endian Field)
 *   [99..130]  tpk_m_y (32 bytes, big-endian Field)
 *   [131..134] version (u32 big-endian, = 2)
 *
 * The nonce binding cryptographically ties both pubkeys to the Apple attestation.
 *
 * Total padded to 169 bytes. Actual DER length = 135 bytes.
 */
function buildClientDataWithCommittedKeys(
  grumpkinPkXBytes,
  grumpkinPkYBytes,
  tpkMXBytes,
  tpkMYBytes,
) {
  for (const [label, bytes] of [
    ["Grumpkin pubkey x", grumpkinPkXBytes],
    ["Grumpkin pubkey y", grumpkinPkYBytes],
    ["Tagging pubkey x", tpkMXBytes],
    ["Tagging pubkey y", tpkMYBytes],
  ]) {
    if (bytes.length !== 32) {
      throw new Error(`${label} must be 32 bytes`)
    }
  }

  const CLIENT_DATA_MAX_LEN = 169
  const clientDataActual = new Uint8Array(132) // 32 + 32 + 32 + 32 + 4 bytes
  clientDataActual.set(grumpkinPkXBytes, 0)
  clientDataActual.set(grumpkinPkYBytes, 32)
  clientDataActual.set(tpkMXBytes, 64)
  clientDataActual.set(tpkMYBytes, 96)
  // version = 2 (big-endian u32)
  clientDataActual[128] = 0x00
  clientDataActual[129] = 0x00
  clientDataActual[130] = 0x00
  clientDataActual[131] = 0x02

  // Wrap in ASN.1 SEQUENCE so circuit's unsafe_get_asn1_element_length can parse it
  const clientDataAsn1 = buildSequence(Array.from(clientDataActual))
  if (clientDataAsn1[0] !== 0x30 || clientDataAsn1[1] !== 0x81 || clientDataAsn1[2] !== 0x84) {
    throw new Error("Unexpected client_data DER header")
  }

  if (clientDataAsn1.length > CLIENT_DATA_MAX_LEN) {
    throw new Error(`Client data too long: ${clientDataAsn1.length} > ${CLIENT_DATA_MAX_LEN}`)
  }

  const clientData = new Uint8Array(CLIENT_DATA_MAX_LEN)
  clientData.set(clientDataAsn1)
  return { clientData: Array.from(clientData), clientDataLen: clientDataAsn1.length }
}

// ============================================================================
// Grumpkin/tagging key generation (embedded in client_data)
// ============================================================================

/**
 * Generate a deterministic Grumpkin keypair for test fixtures.
 * In production, the keypair is generated randomly on the device.
 * Here we use a fixed seed for reproducibility.
 */
async function generateGrumpkinKey() {
  // Deterministic seed for reproducible fixtures
  const GRUMPKIN_SEED = new Uint8Array([
    0xde, 0xad, 0xbe, 0xef, 0xca, 0xfe, 0xba, 0xbe, 0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef,
    0xfe, 0xdc, 0xba, 0x98, 0x76, 0x54, 0x32, 0x10, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0xa0, 0xb0,
  ])

  const grumpkinScalar = GrumpkinScalar.fromBufferReduce(Buffer.from(GRUMPKIN_SEED))
  const schnorr = new Schnorr()
  const pk = await schnorr.computePublicKey(grumpkinScalar)
  const pkBuf = pk.toBuffer()

  const pkXBytes = pkBuf.subarray(0, 32)
  const pkYBytes = pkBuf.subarray(32, 64)

  return {
    pkX: "0x" + Buffer.from(pkXBytes).toString("hex"),
    pkY: "0x" + Buffer.from(pkYBytes).toString("hex"),
    pkXBytes: Array.from(pkXBytes),
    pkYBytes: Array.from(pkYBytes),
  }
}

/**
 * Derive the tagging public key from the first sandbox test account.
 * This ensures the cert chain proof's tpk_m_hash matches the deployer
 * account used in integration tests.
 */
async function generateTaggingPublicKey() {
  const accountsData = await getInitialTestAccountsData()
  const deployerSecret = accountsData[0].secret
  const keys = await deriveKeys(deployerSecret)
  const tpkM = keys.masterTaggingPublicKey

  const pkXField = BigInt(tpkM.x.toString())
  const pkYField = BigInt(tpkM.y.toString())
  const pkXBytes = fieldToBytesBE(pkXField)
  const pkYBytes = fieldToBytesBE(pkYField)
  const tpkMHash = poseidon2Hash([TPK_M_HASH_DOM_SEP, pkXField, pkYField])

  return {
    pkX: "0x" + Buffer.from(pkXBytes).toString("hex"),
    pkY: "0x" + Buffer.from(pkYBytes).toString("hex"),
    pkXBytes: Array.from(pkXBytes),
    pkYBytes: Array.from(pkYBytes),
    hash: fieldToHex(tpkMHash),
  }
}

// ============================================================================
// Certificate signing
// ============================================================================

/**
 * Sign intermediate TBS with root key (P-384/SHA-384).
 * Returns 96-byte raw signature r(48)||s(48).
 */
function signIntermediateTBS(tbsBytes, rootPrivateKey) {
  // Hash with SHA-384
  const hash = sha384(new Uint8Array(tbsBytes))
  // Sign (prehash: false since we already hashed)
  const sig = p384.sign(hash, rootPrivateKey, { prehash: false, lowS: true })
  return Array.from(sig.toCompactRawBytes()) // 96 bytes: r(48) || s(48)
}

/**
 * Sign credential TBS with intermediate key (P-384/SHA-256).
 * The credential cert uses SHA-256 for hashing but P-384 for signing.
 */
function signCredentialTBS(tbsBytes, intermediatePrivateKey) {
  // Hash with SHA-256, then zero-pad to 48 bytes for P-384 ECDSA
  const hash = sha256(new Uint8Array(tbsBytes))
  // P-384 sign expects hash bytes; noble/curves handles the truncation internally
  const sig = p384.sign(hash, intermediatePrivateKey, { prehash: false, lowS: true })
  return Array.from(sig.toCompactRawBytes()) // 96 bytes
}

// ============================================================================
// Fixture generation
// ============================================================================

function padToLength(arr, len) {
  const padded = new Array(len).fill(0)
  for (let i = 0; i < arr.length && i < len; i++) {
    padded[i] = arr[i]
  }
  return padded
}

/**
 * Get the ASN.1 content length from a DER-encoded TLV.
 * Replicates unsafe_get_asn1_element_length from Noir.
 */
function getAsn1ElementLength(data) {
  let offset = 1 // skip tag
  const lengthByte = data[offset]
  offset++

  let contentLength = 0
  if ((lengthByte & 0x80) === 0) {
    contentLength = lengthByte
  } else {
    const numLengthBytes = lengthByte & 0x7f
    for (let i = 0; i < numLengthBytes; i++) {
      contentLength = (contentLength << 8) | data[offset + i]
    }
    offset += numLengthBytes
  }
  return offset + contentLength
}

async function generateValidFixture(aaguid, environment, description) {
  // Generate keys
  const rootKey = getP384PublicKey(ROOT_PRIVATE_KEY)
  const intermediateKey = getP384PublicKey(INTERMEDIATE_PRIVATE_KEY)
  const credentialKey = getP256PublicKey(P256_PRIVATE_KEY)

  // Generate Grumpkin keypair (embedded in client_data)
  const grumpkin = await generateGrumpkinKey()
  const taggingKey = await generateTaggingPublicKey()

  // Build client data with Grumpkin and tagging pubkeys embedded
  const { clientData, clientDataLen } = buildClientDataWithCommittedKeys(
    new Uint8Array(grumpkin.pkXBytes),
    new Uint8Array(grumpkin.pkYBytes),
    new Uint8Array(taggingKey.pkXBytes),
    new Uint8Array(taggingKey.pkYBytes),
  )

  // Compute client data hash (Poseidon2 packed, matching Noir)
  const clientDataHash = poseidon2HashPacked(clientData, clientDataLen)
  const clientDataHashBytes = fieldToBytesBE(clientDataHash)

  // Build auth data
  const { authData, authDataLen } = buildAuthData(credentialKey, aaguid)

  // Compute nonce = SHA-256(auth_data[0..authDataLen] || client_data_hash[0..32])
  const nonceInput = new Uint8Array(authDataLen + 32)
  nonceInput.set(authData.slice(0, authDataLen))
  nonceInput.set(clientDataHashBytes, authDataLen)
  const nonce = sha256(nonceInput)

  // Build TBS certificates
  const intermediateTbsRaw = buildIntermediateTBS(intermediateKey)
  const credentialTbsRaw = buildCredentialTBS(credentialKey, nonce)

  // Sign certificates
  const intermediateSig = signIntermediateTBS(intermediateTbsRaw, ROOT_PRIVATE_KEY)
  const credentialSig = signCredentialTBS(credentialTbsRaw, INTERMEDIATE_PRIVATE_KEY)

  // Pad TBS to max sizes
  const intermediateTbs = padToLength(intermediateTbsRaw, 500)
  const credentialTbs = padToLength(credentialTbsRaw, 1000)

  console.log(`  Intermediate TBS actual length: ${intermediateTbsRaw.length}`)
  console.log(`  Credential TBS actual length: ${credentialTbsRaw.length}`)
  console.log(`  Auth data actual length: ${authDataLen}`)
  console.log(`  Client data actual length: ${clientDataLen}`)

  return {
    apple_root_key_x: rootKey.x,
    apple_root_key_y: rootKey.y,
    intermediate_key_x: intermediateKey.x,
    intermediate_key_y: intermediateKey.y,
    intermediate_tbs: intermediateTbs,
    intermediate_sig: intermediateSig,
    credential_tbs: credentialTbs,
    credential_sig: credentialSig,
    auth_data: authData,
    client_data: clientData,
    expected_grumpkin_pk_x: grumpkin.pkX,
    expected_grumpkin_pk_y: grumpkin.pkY,
    expected_tpk_m_x: taggingKey.pkX,
    expected_tpk_m_y: taggingKey.pkY,
    expected_tpk_m_hash: taggingKey.hash,
    description,
  }
}

async function main() {
  const fixtures = {}

  // 1. Valid dev environment (happy path)
  console.log("\n[1] valid_dev")
  fixtures["valid_dev"] = await generateValidFixture(
    AAGUID_DEVELOPMENT,
    0,
    "Happy path: valid cert chain, dev environment",
  )

  // 1b. Valid production environment
  console.log("\n[1b] valid_prod")
  fixtures["valid_prod"] = await generateValidFixture(
    AAGUID_PRODUCTION,
    1,
    "Happy path: valid cert chain, production environment",
  )

  // 2. Wrong root key
  console.log("\n[2] wrong_root_key")
  const wrongRootFixture = JSON.parse(JSON.stringify(fixtures["valid_dev"]))
  // Replace root key x with a different P-384 public key
  const wrongRootPrivKey = new Uint8Array(48)
  wrongRootPrivKey.set([0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77])
  for (let i = 8; i < 48; i++) wrongRootPrivKey[i] = (i * 3) & 0xff
  const wrongRootPubKey = getP384PublicKey(wrongRootPrivKey)
  wrongRootFixture.apple_root_key_x = wrongRootPubKey.x
  wrongRootFixture.apple_root_key_y = wrongRootPubKey.y
  wrongRootFixture.description = "Wrong root key: intermediate cert sig won't verify"
  fixtures["wrong_root_key"] = wrongRootFixture

  // 3. Tampered credential TBS
  console.log("\n[3] tampered_credential_tbs")
  const tamperedCredTbs = JSON.parse(JSON.stringify(fixtures["valid_dev"]))
  // Flip a byte in the credential TBS (after the first few structural bytes)
  tamperedCredTbs.credential_tbs[20] ^= 0xff
  tamperedCredTbs.description = "Tampered credential TBS: sig won't verify after byte flip"
  fixtures["tampered_credential_tbs"] = tamperedCredTbs

  // 4. Wrong nonce (modify auth_data after nonce computation)
  console.log("\n[4] wrong_nonce")
  const wrongNonceFixture = JSON.parse(JSON.stringify(fixtures["valid_dev"]))
  // Flip a byte in auth_data (within the actual data region, not padding)
  wrongNonceFixture.auth_data[10] ^= 0xff
  wrongNonceFixture.description = "Wrong nonce: auth_data modified after nonce computation"
  fixtures["wrong_nonce"] = wrongNonceFixture

  // 5. Wrong environment (AAGUID=dev but environment=0x01 production)
  console.log("\n[5] wrong_environment")
  const wrongEnvFixture = JSON.parse(JSON.stringify(fixtures["valid_dev"]))
  wrongEnvFixture.environment = 1 // production
  wrongEnvFixture.description = "Wrong environment: AAGUID=dev but environment=production"
  fixtures["wrong_environment"] = wrongEnvFixture

  // 6. Wrong Grumpkin key in client_data (tamper pk_x after nonce computation)
  console.log("\n[6] wrong_grumpkin_key")
  const wrongGrumpkinFixture = JSON.parse(JSON.stringify(fixtures["valid_dev"]))
  // Flip a byte in the Grumpkin pk_x region of client_data (offset 3..34 after ASN.1 header)
  wrongGrumpkinFixture.client_data[4] ^= 0xff
  wrongGrumpkinFixture.description =
    "Wrong Grumpkin key: client_data modified after nonce, nonce check will fail"
  fixtures["wrong_grumpkin_key"] = wrongGrumpkinFixture

  // 7. Wrong tagging key in client_data (tamper tpk_m_x after nonce computation)
  console.log("\n[7] wrong_tagging_key")
  const wrongTaggingFixture = JSON.parse(JSON.stringify(fixtures["valid_dev"]))
  wrongTaggingFixture.client_data[70] ^= 0xff
  wrongTaggingFixture.description =
    "Wrong tagging key: client_data modified after nonce, nonce check will fail"
  fixtures["wrong_tagging_key"] = wrongTaggingFixture

  // Write all fixtures
  for (const [name, fixture] of Object.entries(fixtures)) {
    const filename = `cert-chain-${name}.json`
    const filepath = join(outputDir, filename)
    writeFileSync(filepath, JSON.stringify(fixture, null, 2))
    console.log(`  Written: ${filename} -- ${fixture.description}`)
  }

  console.log(`\nGenerated ${Object.keys(fixtures).length} fixtures in ${outputDir}`)
}

console.log("Generating cert chain fixtures...")
console.log("=".repeat(60))

try {
  await main()
  console.log("\n" + "=".repeat(60))
  console.log("Success! All cert chain fixtures generated.")
  console.log("\nNext steps:")
  console.log("1. Run: npx tsx scripts/generate-cert-chain-proof.mjs")
  console.log("2. This will write Prover.toml and run nargo prove")
} catch (error) {
  console.error("\nError generating fixtures:", error)
  process.exit(1)
}
