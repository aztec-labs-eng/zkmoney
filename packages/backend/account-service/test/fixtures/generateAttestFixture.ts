/**
 * Synthetic CBOR attestation & assertion generator for App-Attest tests.
 *
 * Adapted from ens-gateway's fixture for the account-service:
 *   - generateAttestation derives keyId from the credential pubkey FIRST, then
 *     binds clientDataHash = sha256(preimage(keyId)) into the cert nonce (the
 *     account-service attest preimage is keyed by keyId, so the keyId must exist
 *     before the challenge is computed). It returns the clientDataHash it used.
 *   - generateAssertion takes a Buffer clientDataHash (matching the gate's
 *     32-byte digest boundary), not a hex string.
 *
 * The CA chain is process-wide, the credential key is per call: pass a
 * `createTestCredential()` result to mint a distinct keyId (one simulated
 * device); omit it and every call shares one key, and therefore one subject.
 *
 * Uses @peculiar/x509 for cert generation with precise control over the Apple
 * nonce extension encoding. Produces CBOR blobs that pass AppAttestVerifier.
 */

import { createHash } from "node:crypto"
import * as x509 from "@peculiar/x509"
import { encode } from "cbor-x"
import { p256 } from "@noble/curves/p256"

// Use Node's built-in Web Crypto API.
x509.cryptoProvider.set(globalThis.crypto as Crypto)

// ── Constants ───────────────────────────────────────────────────────────────

export const TEST_APP_ID = "apple-app-attest"
const APPLE_NONCE_OID = "1.2.840.113635.100.8.2"
/** Development-environment AAGUID — inject as AppAttestVerifier opts.aaguid in tests. */
export const TEST_AAGUID = Buffer.from("appattestdevelop", "ascii")

// ── Cached cert chain + credential keys ─────────────────────────────────────

interface TestChain {
  rootCert: x509.X509Certificate
  rootKeyPair: CryptoKeyPair
  intermediateKeyPair: CryptoKeyPair
  intermediateCertDer: ArrayBuffer
}

/** One device's credential key. keyId is its digest, so a distinct key is a distinct subject. */
export interface TestCredential {
  keyPair: CryptoKeyPair
  privateKeyRaw: Uint8Array
  publicKeyUncompressed: Uint8Array
}

// Memoized as promises, not values: callers minting credentials in parallel must share one root
// CA, or a verifier pinned to one PEM rejects the other's chain.
let _chain: Promise<TestChain> | null = null
let _defaultCredential: Promise<TestCredential> | null = null

function getChain(): Promise<TestChain> {
  if (!_chain) _chain = buildChain()
  return _chain
}

async function buildChain(): Promise<TestChain> {
  // Root CA (P-384).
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

  // Intermediate CA (P-384, signed by root).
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

  return {
    rootCert,
    rootKeyPair,
    intermediateKeyPair,
    intermediateCertDer: intermediateCert.rawData,
  }
}

/** A fresh P-256 credential key under the same test CA — one simulated device. */
export async function createTestCredential(): Promise<TestCredential> {
  const credAlg: EcKeyGenParams = { name: "ECDSA", namedCurve: "P-256" }
  const keyPair = await globalThis.crypto.subtle.generateKey(credAlg, true, ["sign", "verify"])
  const jwk = await globalThis.crypto.subtle.exportKey("jwk", keyPair.privateKey)
  const privateKeyRaw = new Uint8Array(Buffer.from(jwk.d!, "base64url"))
  // Uncompressed public key (65 bytes).
  return { keyPair, privateKeyRaw, publicKeyUncompressed: p256.getPublicKey(privateKeyRaw, false) }
}

/** The process-wide credential used whenever a caller passes none. */
function defaultCredential(): Promise<TestCredential> {
  if (!_defaultCredential) _defaultCredential = createTestCredential()
  return _defaultCredential
}

// ── Apple nonce extension encoder ───────────────────────────────────────────

/**
 * Build the Apple nonce extension value matching the ASN.1 structure
 * AppAttestVerifier.extractOidExtension expects:
 *   SEQUENCE { [1] EXPLICIT { OCTET STRING (nonce, 32 bytes) } }
 */
function buildAppleNonceExtensionValue(nonce: Buffer): ArrayBuffer {
  // Inner: OCTET STRING (04 20 <32 bytes>).
  const octetString = new Uint8Array([0x04, 0x20, ...nonce])
  // [1] EXPLICIT (A1 <len> <octetString>).
  const explicit1 = new Uint8Array([0xa1, octetString.length, ...octetString])
  // SEQUENCE { [1] { OCTET STRING } } — matching real Apple certs.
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
    TEST_AAGUID,                     // 16
    Buffer.from([0x00, 0x20]),       // credIdLen = 32
    credentialId,                    // 32
    cborKey,                         // 77
  ])
}

function buildAssertionAuthData(counter: number, appId: string): Buffer {
  const rpIdHash = createHash("sha256").update(appId).digest()
  const counterBuf = Buffer.alloc(4)
  counterBuf.writeUInt32BE(counter)
  return Buffer.concat([rpIdHash, Buffer.from([0x01]), counterBuf])
}

/** Minimal DER encoder for (r, s) — lets us forge a high-s P-256 signature. */
function derEncodeSig(r: bigint, s: bigint): Buffer {
  const enc = (x: bigint): Buffer => {
    let b = Buffer.from(x.toString(16).padStart(64, "0"), "hex")
    let i = 0
    while (i < b.length - 1 && b[i] === 0) i++
    b = b.subarray(i)
    if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0x00]), b])
    return b
  }
  const rb = enc(r)
  const sb = enc(s)
  const body = Buffer.concat([Buffer.from([0x02, rb.length]), rb, Buffer.from([0x02, sb.length]), sb])
  return Buffer.concat([Buffer.from([0x30, body.length]), body])
}

// ── Public API ──────────────────────────────────────────────────────────────

/** Get the test root CA PEM (inject as AppAttestVerifier opts.rootCaPem). */
export async function getTestRootCaPem(): Promise<string> {
  const chain = await getChain()
  return chain.rootCert.toString("pem")
}

/**
 * Generate a CBOR-encoded App Attest attestation.
 *
 * `preimage(keyId)` is the attest-challenge string the cert nonce binds — pass
 * the route's canonical ATTEST_KEY_PREIMAGE so the fixture and the route agree
 * byte-for-byte. The returned `clientDataHash` is the 32-byte digest the
 * verifier expects. `opts.credential` mints the attestation under a caller-owned
 * key; without it every call shares one key and therefore one keyId.
 */
export async function generateAttestation(
  preimage: (keyId: string) => string,
  opts?: { credentialNotAfter?: Date; credential?: TestCredential },
): Promise<{
  attestation: string
  keyId: string
  publicKey: string
  clientDataHash: Buffer
}> {
  const chain = await getChain()
  const credential = opts?.credential ?? (await defaultCredential())

  // keyId is derived from the credential pubkey first; the challenge binds it.
  const keyId = createHash("sha256").update(credential.publicKeyUncompressed).digest("base64")
  const clientDataHash = createHash("sha256").update(preimage(keyId), "utf-8").digest()

  const authData = buildAttestationAuthData(credential.publicKeyUncompressed)

  // nonce = SHA-256(authData || clientDataHash).
  const nonce = createHash("sha256").update(Buffer.concat([authData, clientDataHash])).digest()

  // Build the credential cert with the Apple nonce extension.
  const nonceExtValue = buildAppleNonceExtensionValue(nonce)
  const credentialCert = await x509.X509CertificateGenerator.create({
    serialNumber: "03",
    subject: "CN=Credential Certificate",
    issuer: "CN=Test Intermediate CA",
    notBefore: new Date("2025-06-01"),
    notAfter: opts?.credentialNotAfter ?? new Date("2035-06-01"),
    signingKey: chain.intermediateKeyPair.privateKey,
    publicKey: credential.keyPair.publicKey,
    signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
    extensions: [new x509.Extension(APPLE_NONCE_OID, false, nonceExtValue)],
  })

  const attestationObj = {
    fmt: "apple-appattest",
    attStmt: {
      x5c: [Buffer.from(credentialCert.rawData), Buffer.from(chain.intermediateCertDer)],
    },
    authData,
  }

  return {
    attestation: Buffer.from(encode(attestationObj)).toString("base64"),
    keyId,
    publicKey: Buffer.from(credential.publicKeyUncompressed).toString("hex"),
    clientDataHash,
  }
}

/**
 * Generate a CBOR-encoded App Attest assertion over `clientDataHash` (a 32-byte
 * Buffer — the same digest the gate passes the verifier). `appId` defaults to
 * the test app id; override it to forge an rpIdHash mismatch. `credential` must
 * be the one the matching attestation was minted under.
 */
export async function generateAssertion(
  clientDataHash: Buffer,
  counter: number,
  appId: string = TEST_APP_ID,
  highS: boolean = false,
  credential?: TestCredential,
): Promise<string> {
  const key = credential ?? (await defaultCredential())
  const authenticatorData = buildAssertionAuthData(counter, appId)

  const nonce = createHash("sha256")
    .update(Buffer.concat([authenticatorData, clientDataHash]))
    .digest()

  // prehash matches real devices: the Secure Enclave signs SHA256(nonce). A real
  // Secure Enclave emits either s-half; `highS` forges the high-s variant to prove
  // the verifier (noble p256, lowS:false) still accepts it.
  const sig = p256.sign(nonce, key.privateKeyRaw, { lowS: true, prehash: true })
  const signature = highS
    ? derEncodeSig(sig.r, p256.CURVE.n - sig.s)
    : Buffer.from(sig.toDERRawBytes())

  const assertionObj = { authenticatorData, signature }

  return Buffer.from(encode(assertionObj)).toString("base64")
}
