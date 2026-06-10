/**
 * Synthetic CBOR attestation & assertion generator for App Attest integration tests.
 *
 * Uses @peculiar/x509 for cert generation with precise control over the
 * Apple nonce extension encoding. Produces CBOR blobs that pass AppAttestVerifier.
 */

import { createHash } from "node:crypto"
import * as x509 from "@peculiar/x509"
import { encode } from "cbor-x"
import { p256 } from "@noble/curves/p256"

// Use Node's built-in Web Crypto API
x509.cryptoProvider.set(globalThis.crypto as Crypto)

// ── Constants ───────────────────────────────────────────────────────────────

export const TEST_APP_ID = "apple-app-attest"
const APPLE_NONCE_OID = "1.2.840.113635.100.8.2"
const AAGUID_DEVELOPMENT = Buffer.from("appattestdevelop", "ascii")

// ── Cached cert chain ───────────────────────────────────────────────────────

interface TestChain {
  rootCert: x509.X509Certificate
  rootKeyPair: CryptoKeyPair
  intermediateKeyPair: CryptoKeyPair
  intermediateCertDer: ArrayBuffer
  credentialKeyPair: CryptoKeyPair
  credentialPrivateKeyRaw: Uint8Array
  credentialPublicKeyUncompressed: Uint8Array
}

let _chain: TestChain | null = null

async function getChain(): Promise<TestChain> {
  if (_chain) return _chain

  // Root CA (P-384)
  const rootAlg: EcKeyGenParams = { name: "ECDSA", namedCurve: "P-384" }
  const rootKeyPair = await globalThis.crypto.subtle.generateKey(rootAlg, true, ["sign", "verify"])
  const rootCert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: "01",
    name: "CN=Test Root CA",
    notBefore: new Date("2025-01-01"),
    notAfter: new Date("2035-01-01"),
    keys: rootKeyPair,
    signingAlgorithm: { name: "ECDSA", hash: "SHA-384" },
  })

  // Intermediate CA (P-384, signed by root)
  const intermediateKeyPair = await globalThis.crypto.subtle.generateKey(rootAlg, true, ["sign", "verify"])
  const intermediateCert = await x509.X509CertificateGenerator.create({
    serialNumber: "02",
    subject: "CN=Test Intermediate CA",
    issuer: rootCert.subject,
    notBefore: new Date("2025-01-01"),
    notAfter: new Date("2035-01-01"),
    signingKey: rootKeyPair.privateKey,
    publicKey: intermediateKeyPair.publicKey,
    signingAlgorithm: { name: "ECDSA", hash: "SHA-384" },
  })

  // Credential key (P-256)
  const credAlg: EcKeyGenParams = { name: "ECDSA", namedCurve: "P-256" }
  const credentialKeyPair = await globalThis.crypto.subtle.generateKey(credAlg, true, ["sign", "verify"])

  // Extract raw private key
  const jwk = await globalThis.crypto.subtle.exportKey("jwk", credentialKeyPair.privateKey)
  const credentialPrivateKeyRaw = new Uint8Array(Buffer.from(jwk.d!, "base64url"))

  // Uncompressed public key (65 bytes)
  const credentialPublicKeyUncompressed = p256.getPublicKey(credentialPrivateKeyRaw, false)

  _chain = {
    rootCert,
    rootKeyPair,
    intermediateKeyPair,
    intermediateCertDer: intermediateCert.rawData,
    credentialKeyPair,
    credentialPrivateKeyRaw,
    credentialPublicKeyUncompressed,
  }
  return _chain
}

// ── Apple nonce extension encoder ───────────────────────────────────────────

/**
 * Build the Apple nonce extension value matching the exact ASN.1 structure
 * that AppAttestVerifier.extractOidExtension expects:
 *
 *   SEQUENCE {
 *     [1] EXPLICIT {
 *       OCTET STRING (nonce, 32 bytes)
 *     }
 *   }
 */
function buildAppleNonceExtensionValue(nonce: Buffer): ArrayBuffer {
  // Inner: OCTET STRING (04 20 <32 bytes>)
  const octetString = new Uint8Array([0x04, 0x20, ...nonce])

  // [1] EXPLICIT (A1 <len> <octetString>)
  const explicit1 = new Uint8Array([0xa1, octetString.length, ...octetString])

  // SEQUENCE { [1] { OCTET STRING } } — single SEQUENCE, matching real Apple certs
  const outerSeq = new Uint8Array([0x30, explicit1.length, ...explicit1])

  return outerSeq.buffer
}

// ── Auth data builders ──────────────────────────────────────────────────────

function buildAttestationAuthData(credPubKey: Uint8Array): Buffer {
  const rpIdHash = createHash("sha256").update(TEST_APP_ID).digest()
  const x = credPubKey.subarray(1, 33)
  const y = credPubKey.subarray(33, 65)

  const credentialId = Buffer.alloc(32)
  for (let i = 0; i < 32; i++) credentialId[i] = (i * 7 + 3) & 0xff

  const cborKey = Buffer.from([
    0xa5,
    0x01, 0x02,
    0x03, 0x26,
    0x20, 0x01,
    0x21, 0x58, 0x20, ...x,
    0x22, 0x58, 0x20, ...y,
  ])

  return Buffer.concat([
    rpIdHash,                        // 32
    Buffer.from([0x41]),             // flags: UP=1, AT=1
    Buffer.alloc(4),                 // signCount = 0
    AAGUID_DEVELOPMENT,              // 16
    Buffer.from([0x00, 0x20]),       // credIdLen = 32
    credentialId,                    // 32
    cborKey,                         // 77
  ])
}

function buildAssertionAuthData(counter: number): Buffer {
  const rpIdHash = createHash("sha256").update(TEST_APP_ID).digest()
  const counterBuf = Buffer.alloc(4)
  counterBuf.writeUInt32BE(counter)
  return Buffer.concat([rpIdHash, Buffer.from([0x01]), counterBuf])
}

// ── Public API ──────────────────────────────────────────────────────────────

/** Get the test root CA PEM. */
export async function getTestRootCaPem(): Promise<string> {
  const chain = await getChain()
  return chain.rootCert.toString("pem")
}

/**
 * Generate a CBOR-encoded App Attest attestation.
 *
 * The clientDataHash binds (l2Address, taggingPublicKey) together to match
 * the server's attestKey route: SHA-256(`${l2Address}:${taggingPublicKey}`).
 */
export async function generateAttestation(
  l2Address: string,
  taggingPublicKey: string,
): Promise<{
  attestation: string
  keyId: string
  publicKey: string
}> {
  const chain = await getChain()
  const clientDataHash = createHash("sha256")
    .update(`${l2Address}:${taggingPublicKey}`, "utf-8")
    .digest()

  const authData = buildAttestationAuthData(chain.credentialPublicKeyUncompressed)

  // nonce = SHA-256(authData || clientDataHash)
  const nonce = createHash("sha256")
    .update(Buffer.concat([authData, clientDataHash]))
    .digest()

  // Build credential cert with Apple nonce extension
  const nonceExtValue = buildAppleNonceExtensionValue(nonce)
  const credentialCert = await x509.X509CertificateGenerator.create({
    serialNumber: "03",
    subject: "CN=Credential Certificate",
    issuer: "CN=Test Intermediate CA",
    notBefore: new Date("2025-06-01"),
    notAfter: new Date("2035-06-01"),
    signingKey: chain.intermediateKeyPair.privateKey,
    publicKey: chain.credentialKeyPair.publicKey,
    signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
    extensions: [
      new x509.Extension(APPLE_NONCE_OID, false, nonceExtValue),
    ],
  })

  // CBOR-encode attestation
  const attestationObj = {
    fmt: "apple-appattest",
    attStmt: {
      x5c: [
        Buffer.from(credentialCert.rawData),
        Buffer.from(chain.intermediateCertDer),
      ],
    },
    authData,
  }

  const attestation = Buffer.from(encode(attestationObj)).toString("base64")
  const keyId = createHash("sha256").update(chain.credentialPublicKeyUncompressed).digest("base64")
  const publicKey = Buffer.from(chain.credentialPublicKeyUncompressed).toString("hex")

  return { attestation, keyId, publicKey }
}

/**
 * Generate a CBOR-encoded App Attest assertion.
 */
export async function generateAssertion(clientDataHash: string, counter: number): Promise<string> {
  const chain = await getChain()
  const authenticatorData = buildAssertionAuthData(counter)
  const clientDataHashBuf = Buffer.from(clientDataHash, "hex")

  const nonce = createHash("sha256")
    .update(Buffer.concat([authenticatorData, clientDataHashBuf]))
    .digest()

  // prehash matches real devices: the Secure Enclave signs SHA256(nonce),
  // not the raw nonce (see AppAttestVerifier.verifyAssertion step 6).
  const sig = p256.sign(nonce, chain.credentialPrivateKeyRaw, { lowS: true, prehash: true })
  const derSig = sig.toDERRawBytes()

  const assertionObj = {
    authenticatorData,
    signature: Buffer.from(derSig),
  }

  return Buffer.from(encode(assertionObj)).toString("base64")
}
