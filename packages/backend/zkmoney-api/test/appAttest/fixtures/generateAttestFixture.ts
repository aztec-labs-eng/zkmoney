/**
 * Synthetic App Attest attestations and assertions, chained to a throwaway test root CA. Uses
 * @peculiar/x509 to write the Apple nonce extension byte for byte.
 */

import { createHash } from "node:crypto"
import * as x509 from "@peculiar/x509"
import { encode } from "cbor-x"
import { p256 } from "@noble/curves/p256"

x509.cryptoProvider.set(globalThis.crypto as Crypto)

export const TEST_APP_ID = "TEAM.apple-app-attest"
const APPLE_NONCE_OID = "1.2.840.113635.100.8.2"
const PRODUCTION_AAGUID = Buffer.concat([Buffer.from("appattest", "ascii"), Buffer.alloc(7)])
const DEVELOPMENT_AAGUID = Buffer.from("appattestdevelop", "ascii")

interface TestChain {
  rootCert: x509.X509Certificate
  intermediateKeyPair: CryptoKeyPair
  intermediateCertDer: ArrayBuffer
  credential: { keyPair: CryptoKeyPair; privateKeyRaw: Uint8Array; publicKey: Uint8Array }
}

// Memoized as a promise so parallel callers share one root CA and one credential key.
let chain: Promise<TestChain> | null = null
const getChain = () => (chain ??= buildChain())

async function buildChain(): Promise<TestChain> {
  const caAlg: EcKeyGenParams = { name: "ECDSA", namedCurve: "P-384" }
  const subtle = globalThis.crypto.subtle
  const rootKeyPair = await subtle.generateKey(caAlg, true, ["sign", "verify"])
  const rootCert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: "01",
    name: "CN=Test Root CA",
    notBefore: new Date("2025-01-01"),
    notAfter: new Date("2035-01-01"),
    keys: rootKeyPair,
    signingAlgorithm: { name: "ECDSA", hash: "SHA-384" },
  })
  const intermediateKeyPair = await subtle.generateKey(caAlg, true, ["sign", "verify"])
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

  const keyPair = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])
  const jwk = await subtle.exportKey("jwk", keyPair.privateKey)
  const privateKeyRaw = new Uint8Array(Buffer.from(jwk.d!, "base64url"))
  return {
    rootCert,
    intermediateKeyPair,
    intermediateCertDer: intermediateCert.rawData,
    credential: { keyPair, privateKeyRaw, publicKey: p256.getPublicKey(privateKeyRaw, false) },
  }
}

/** SEQUENCE { [1] EXPLICIT { OCTET STRING (nonce) } }, as in real Apple credential certs. */
function appleNonceExtensionValue(nonce: Buffer): ArrayBuffer {
  const octetString = new Uint8Array([0x04, 0x20, ...nonce])
  const explicit1 = new Uint8Array([0xa1, octetString.length, ...octetString])
  return new Uint8Array([0x30, explicit1.length, ...explicit1]).buffer
}

function attestationAuthData(credPubKey: Uint8Array, appId: string, aaguid: Buffer): Buffer {
  // App Attest's credential ID is the key ID: SHA-256 of the public key.
  const credentialId = createHash("sha256").update(credPubKey).digest()
  // COSE EC2 key: kty=2, alg=-7, crv=1, x, y.
  const cborKey = Buffer.from([
    0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01,
    0x21, 0x58, 0x20, ...credPubKey.subarray(1, 33),
    0x22, 0x58, 0x20, ...credPubKey.subarray(33, 65),
  ]) // prettier-ignore
  return Buffer.concat([
    createHash("sha256").update(appId).digest(),
    Buffer.from([0x41]), // flags: UP, AT
    Buffer.alloc(4), // signCount
    aaguid,
    Buffer.from([0x00, 0x20]), // credential ID length
    credentialId,
    cborKey,
  ])
}

export async function getTestRootCaPem(): Promise<string> {
  return (await getChain()).rootCert.toString("pem")
}

/** A base64 CBOR attestation over `clientDataHash`. Production environment unless `development`. */
export async function generateAttestation(
  clientDataHash: Buffer,
  opts: { appId?: string; development?: boolean } = {},
): Promise<{ attestation: string; keyId: string }> {
  const { intermediateKeyPair, intermediateCertDer, credential } = await getChain()
  const aaguid = opts.development ? DEVELOPMENT_AAGUID : PRODUCTION_AAGUID
  const authData = attestationAuthData(credential.publicKey, opts.appId ?? TEST_APP_ID, aaguid)
  const nonce = createHash("sha256")
    .update(Buffer.concat([authData, clientDataHash]))
    .digest()
  const credentialCert = await x509.X509CertificateGenerator.create({
    serialNumber: "03",
    subject: "CN=Credential Certificate",
    issuer: "CN=Test Intermediate CA",
    notBefore: new Date("2025-06-01"),
    notAfter: new Date("2035-06-01"),
    signingKey: intermediateKeyPair.privateKey,
    publicKey: credential.keyPair.publicKey,
    signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
    extensions: [new x509.Extension(APPLE_NONCE_OID, false, appleNonceExtensionValue(nonce))],
  })
  const attestation = encode({
    fmt: "apple-appattest",
    attStmt: { x5c: [Buffer.from(credentialCert.rawData), Buffer.from(intermediateCertDer)] },
    authData,
  })
  return {
    attestation: Buffer.from(attestation).toString("base64"),
    keyId: createHash("sha256").update(credential.publicKey).digest("base64"),
  }
}

/** A base64 CBOR assertion over `clientDataHash` with sign counter `counter`. */
export async function generateAssertion(
  clientDataHash: Buffer,
  counter: number,
  highS = false,
): Promise<string> {
  const { credential } = await getChain()
  const counterBuf = Buffer.alloc(4)
  counterBuf.writeUInt32BE(counter)
  const authenticatorData = Buffer.concat([
    createHash("sha256").update(TEST_APP_ID).digest(),
    Buffer.from([0x01]),
    counterBuf,
  ])
  const nonce = createHash("sha256")
    .update(Buffer.concat([authenticatorData, clientDataHash]))
    .digest()
  // The Secure Enclave signs SHA-256(nonce).
  const sig = p256.sign(nonce, credential.privateKeyRaw, { prehash: true })
  // The Secure Enclave emits either s-half; `highS` forges the high one.
  const signature = (highS ? new p256.Signature(sig.r, p256.CURVE.n - sig.s) : sig).toDERRawBytes()
  return Buffer.from(encode({ authenticatorData, signature: Buffer.from(signature) })).toString(
    "base64",
  )
}
