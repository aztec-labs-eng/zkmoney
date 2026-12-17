/**
 * Apple App Attest checks. Pure: the caller stores the key and counter.
 *
 * Attestation: CBOR-decode → verify the x5c chain to the Apple App Attest Root CA → check
 * rpIdHash and a zero counter → pin the environment → recompute the nonce and match it against the leaf cert's
 * OID 1.2.840.113635.100.8.2 extension → check keyId == base64(SHA-256(pubkey)) and the
 * credential ID.
 *
 * Assertion: CBOR-decode → check rpIdHash → read the counter → recompute the nonce → verify
 * the P-256 signature with the stored key. The caller refuses a counter that did not go up.
 *
 * Both throw on any failure.
 */

import { createHash, X509Certificate } from "node:crypto"
import { decode } from "cbor-x"
import { p256 } from "@noble/curves/p256"

// https://www.apple.com/certificateauthority/Apple_App_Attestation_Root_CA.pem
const APPLE_APP_ATTEST_ROOT_CA_PEM = `-----BEGIN CERTIFICATE-----
MIICITCCAaegAwIBAgIQC/O+DvHN0uD7jG5yH2IXmDAKBggqhkjOPQQDAzBSMSYw
JAYDVQQDDB1BcHBsZSBBcHAgQXR0ZXN0YXRpb24gUm9vdCBDQTETMBEGA1UECgwK
QXBwbGUgSW5jLjETMBEGA1UECAwKQ2FsaWZvcm5pYTAeFw0yMDAzMTgxODMyNTNa
Fw00NTAzMTUwMDAwMDBaMFIxJjAkBgNVBAMMHUFwcGxlIEFwcCBBdHRlc3RhdGlv
biBSb290IENBMRMwEQYDVQQKDApBcHBsZSBJbmMuMRMwEQYDVQQIDApDYWxpZm9y
bmlhMHYwEAYHKoZIzj0CAQYFK4EEACIDYgAERTHhmLW07ATaFQIEVwTtT4dyctdh
NbJhFs/Ii2FdCgAHGbpphY3+d8qjuDngIN3WVhQUBHAoMeQ/cLiP1sOUtgjqK9au
Yen1mMEvRq9Sk3Jm5X8U62H+xTD3FE9TgS41o0IwQDAPBgNVHRMBAf8EBTADAQH/
MB0GA1UdDgQWBBSskRBTM72+aEH/pwyp5frq5eWKoTAOBgNVHQ8BAf8EBAMCAQYw
CgYIKoZIzj0EAwMDaAAwZQIwQgFGnBkzsQKisCiundGa4x2dKY+s5FjznocarTky
TyBBLCjbMQR2E495QKPkyKFCAjEAp5+2oNRExhGrgSW5I/4K21TMerQp57WNOAu0
zy0rfCCTeRCFA+bzXMuBOYFEj9ey
-----END CERTIFICATE-----`

// OID of the Apple credential certificate nonce extension.
const APPLE_CRED_CERT_EXTENSION_OID = "1.2.840.113635.100.8.2"

// The App Attest environment AAGUIDs. A development build is signable by anyone with the team's
// provisioning, so a tier that refuses development pins the production AAGUID.
const PRODUCTION_AAGUID = Buffer.concat([Buffer.from("appattest", "ascii"), Buffer.alloc(7)])
const DEVELOPMENT_AAGUID = Buffer.from("appattestdevelop", "ascii")

export type AppAttestEnvironment = "development" | "production"

export interface AppAttestOptions {
  /** `<team ID>.<bundle ID>`. */
  appId: string
  acceptDevelopment: boolean
  /** Overrides the Apple root, so tests can chain to their own CA. */
  rootCaPem?: string
}

const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest()

/**
 * Verifies a base64 CBOR attestation from DCAppAttestService.attestKey over the 32-byte
 * `clientDataHash`, and returns the hex uncompressed P-256 public key.
 */
export function verifyAttestation(
  attestation: string,
  keyId: string,
  clientDataHash: Buffer,
  opts: AppAttestOptions,
): { publicKey: string; environment: AppAttestEnvironment } {
  const decoded = decode(Buffer.from(attestation, "base64"))
  if (decoded?.fmt !== "apple-appattest") throw new Error("unexpected attestation fmt")
  const { attStmt, authData } = decoded
  const x5c: unknown = attStmt?.x5c
  // Refuse non-bytes before Buffer.from, which would allocate a forged `length`.
  if (
    !Array.isArray(x5c) ||
    x5c.length < 2 ||
    !x5c.slice(0, 2).every(isBytes) ||
    !isBytes(authData)
  ) {
    throw new Error("malformed x5c or authData")
  }

  const leafCert = new X509Certificate(Buffer.from(x5c[0]))
  const intermediateCert = new X509Certificate(Buffer.from(x5c[1]))
  const rootCert = new X509Certificate(opts.rootCaPem ?? APPLE_APP_ATTEST_ROOT_CA_PEM)
  if (!intermediateCert.verify(rootCert.publicKey)) {
    throw new Error("intermediate cert not signed by Apple Root CA")
  }
  if (!leafCert.verify(intermediateCert.publicKey)) {
    throw new Error("leaf cert not signed by intermediate CA")
  }
  // Fail closed if a validity window is unparseable.
  const now = Date.now()
  for (const cert of [leafCert, intermediateCert]) {
    const notBefore = Date.parse(cert.validFrom)
    const notAfter = Date.parse(cert.validTo)
    if (Number.isNaN(notBefore) || Number.isNaN(notAfter) || now < notBefore || now > notAfter) {
      throw new Error("certificate outside its validity window")
    }
  }

  // authData: rpIdHash[0..32], flags[32], signCount[33..37], AAGUID[37..53], credential data.
  const authDataBuf = Buffer.from(authData)
  if (authDataBuf.length < 55) throw new Error("authData too short")
  if (!authDataBuf.subarray(0, 32).equals(sha256(opts.appId))) {
    throw new Error("rpIdHash mismatch")
  }
  if ((authDataBuf[32] & 0x40) === 0) throw new Error("attested credential data flag not set")
  if (authDataBuf.readUInt32BE(33) !== 0) throw new Error("attestation counter is not 0")
  const aaguid = authDataBuf.subarray(37, 53)
  const environment: AppAttestEnvironment | undefined = aaguid.equals(PRODUCTION_AAGUID)
    ? "production"
    : opts.acceptDevelopment && aaguid.equals(DEVELOPMENT_AAGUID)
    ? "development"
    : undefined
  if (!environment) throw new Error("App Attest environment not accepted")

  const nonce = extractOidExtension(leafCert, APPLE_CRED_CERT_EXTENSION_OID)
  if (!nonce?.equals(sha256(Buffer.concat([authDataBuf, clientDataHash])))) {
    throw new Error("nonce mismatch")
  }

  const leafPubKeyDer = leafCert.publicKey.export({ type: "spki", format: "der" })
  const rawPubKey = leafPubKeyDer.subarray(leafPubKeyDer.length - 65)
  if (sha256(rawPubKey).toString("base64") !== keyId) throw new Error("keyId mismatch")
  const credentialIdLength = authDataBuf.readUInt16BE(53)
  const credentialId = authDataBuf.subarray(55, 55 + credentialIdLength)
  if (!credentialId.equals(Buffer.from(keyId, "base64"))) throw new Error("credential ID mismatch")

  return { publicKey: rawPubKey.toString("hex"), environment }
}

/**
 * Verifies a base64 CBOR assertion from DCAppAttestService.generateAssertion over the 32-byte
 * `clientDataHash` against the stored hex `publicKey`, and returns its counter.
 */
export function verifyAssertion(
  assertion: string,
  publicKey: string,
  clientDataHash: Buffer,
  opts: Pick<AppAttestOptions, "appId">,
): number {
  const decoded = decode(Buffer.from(assertion, "base64"))
  const authenticatorData: unknown = decoded?.authenticatorData ?? decoded?.[1]
  const signature: unknown = decoded?.signature ?? decoded?.[2]
  if (!isBytes(authenticatorData) || !isBytes(signature)) {
    throw new Error("malformed authenticatorData or signature")
  }

  const authBuf = Buffer.from(authenticatorData)
  if (authBuf.length < 37) throw new Error("authenticatorData too short")
  if (!authBuf.subarray(0, 32).equals(sha256(opts.appId))) throw new Error("rpIdHash mismatch")
  const counter = authBuf.readUInt32BE(33)

  // The Secure Enclave signs SHA-256(nonce), so noble must prehash. Its signatures are not
  // normalized to low-s, so high-s must stay accepted.
  const nonce = sha256(Buffer.concat([authBuf, clientDataHash]))
  if (
    !p256.verify(signature, nonce, Buffer.from(publicKey, "hex"), { prehash: true, lowS: false })
  ) {
    throw new Error("signature verification failed")
  }
  return counter
}

const isBytes = (value: unknown): value is Uint8Array => value instanceof Uint8Array

/**
 * Reads the nonce from a leaf cert's Apple credential extension, ASN.1
 * SEQUENCE { [1] EXPLICIT OCTET STRING (nonce) }. Node's X509Certificate does not expose
 * arbitrary extensions, so this walks the raw DER.
 */
function extractOidExtension(cert: X509Certificate, oid: string): Buffer | null {
  const certDer = cert.raw
  const oidDer = encodeOid(oid)
  const oidIndex = certDer.indexOf(oidDer)
  if (oidIndex < 0) return null

  let pos = oidIndex + oidDer.length
  // Skip the critical flag if present: tag 0x01, length 0x01, value.
  if (certDer[pos] === 0x01) pos += 3
  // OCTET STRING → SEQUENCE → [1] EXPLICIT → OCTET STRING (nonce).
  for (const tag of [0x04, 0x30, 0xa1]) {
    if (certDer[pos++] !== tag) return null
    pos += readAsn1Length(certDer, pos).bytesRead
  }
  if (certDer[pos++] !== 0x04) return null
  const { length, bytesRead } = readAsn1Length(certDer, pos)
  pos += bytesRead
  return Buffer.from(certDer.subarray(pos, pos + length))
}

/** DER-encodes a dotted OID with its 0x06 tag and length. */
function encodeOid(oid: string): Buffer {
  const parts = oid.split(".").map(Number)
  const bytes = [40 * parts[0] + parts[1]]
  for (let val of parts.slice(2)) {
    const encoded = [val & 0x7f]
    while ((val >>= 7) > 0) encoded.unshift((val & 0x7f) | 0x80)
    bytes.push(...encoded)
  }
  return Buffer.from([0x06, bytes.length, ...bytes])
}

function readAsn1Length(buf: Buffer, pos: number): { length: number; bytesRead: number } {
  const first = buf[pos]
  if (first < 0x80) return { length: first, bytesRead: 1 }
  const numBytes = first & 0x7f
  let length = 0
  for (let i = 0; i < numBytes; i++) length = (length << 8) | buf[pos + 1 + i]
  return { length, bytesRead: 1 + numBytes }
}
