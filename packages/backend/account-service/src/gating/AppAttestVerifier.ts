/**
 * AppAttestVerifier — verifies Apple App Attest attestations and assertions.
 *
 * Ported from ens-gateway with two account-service adaptations:
 *   - verifyAssertion returns the assertion's signCount and does NOT advance the
 *     counter; the App-Attest gate performs the atomic compare-and-swap after
 *     verification (the TOCTOU hardening in PgAppAttestStore.advanceCounter).
 *   - clientDataHash crosses the boundary as a 32-byte Buffer (the gate hashes
 *     the service-namespaced preimage and passes the digest directly), so there
 *     is no hex round-trip on either method.
 *
 * Attestation (verifyAttestation): CBOR-decode → verify the x5c chain to the
 * Apple App Attest Root CA → check rpIdHash → recompute the nonce and match it
 * against the leaf cert's OID 1.2.840.113635.100.8.2 extension → check
 * keyId == base64(SHA-256(pubkey)) → return the credential public key.
 *
 * Assertion (verifyAssertion): CBOR-decode → check rpIdHash → parse the counter
 * → recompute the nonce → verify the P-256 signature with the stored key →
 * return { signCount }. Throws on any failure.
 */

import { createHash, X509Certificate } from "node:crypto"
import { decode } from "cbor-x"
import { p256 } from "@noble/curves/p256"
import type { AttestRecord } from "../stores/PgAppAttestStore.js"

// ── Apple App Attest Root CA ──────────────────────────────────────────────────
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

// ── App Attest identity ───────────────────────────────────────────────────────

const APP_ID = "YL5MS3Z639.xyz.obsidion.mobile"

// OID for the Apple credential certificate nonce extension.
const APPLE_CRED_CERT_EXTENSION_OID = "1.2.840.113635.100.8.2"

// Production App Attest environment AAGUID ("appattest" + 7 NUL bytes). The
// development environment uses "appattestdevelop"; a production backend must
// reject development attestations — a debug build of the app (signable by anyone
// with the team's provisioning) could otherwise enroll keys against the
// money-signing service.
const APPLE_PROD_AAGUID = Buffer.concat([Buffer.from("appattest", "ascii"), Buffer.alloc(7)])

/** The verifier only reads a stored device key by id (it never writes). */
export interface AttestKeyStore {
  getByKeyId(keyId: string): Promise<AttestRecord | undefined>
}

export interface AppAttestVerifierOpts {
  rootCaPem?: string
  appId?: string
  /** Expected attestation AAGUID. Defaults to the production environment. */
  aaguid?: Buffer
}

export class AppAttestVerifier {
  private testMode: boolean
  private store: AttestKeyStore | null
  private rootCaPem: string
  private rpIdHash: Buffer
  private expectedAaguid: Buffer

  constructor(
    testMode: boolean = false,
    store: AttestKeyStore | null = null,
    opts?: AppAttestVerifierOpts,
  ) {
    this.testMode = testMode
    this.store = store
    this.rootCaPem = opts?.rootCaPem ?? APPLE_APP_ATTEST_ROOT_CA_PEM
    this.rpIdHash = createHash("sha256")
      .update(opts?.appId ?? APP_ID)
      .digest()
    this.expectedAaguid = opts?.aaguid ?? APPLE_PROD_AAGUID
  }

  /**
   * Verify an Apple App Attest attestation object (the one-time device-key
   * registration proof).
   *
   * @param attestation  Base64-encoded CBOR attestation from DCAppAttestService.attestKey
   * @param clientDataHash  32-byte challenge digest (the attest preimage hash)
   * @param keyId  base64(SHA-256(pubkey)) from DCAppAttestService.generateKey
   * @returns  { publicKey } (hex of the uncompressed P-256 key) on success, null on failure
   */
  async verifyAttestation(
    attestation: string,
    clientDataHash: Buffer,
    keyId: string,
  ): Promise<{ publicKey: string } | null> {
    if (this.testMode) {
      return { publicKey: "04" + "00".repeat(64) }
    }
    if (clientDataHash.length !== 32) {
      console.error("[AppAttestVerifier] clientDataHash must be a 32-byte digest")
      return null
    }

    try {
      // 1. CBOR-decode the base64 attestation object.
      const attestBuf = Buffer.from(attestation, "base64")
      const decoded = decode(attestBuf)
      if (decoded?.fmt !== "apple-appattest") {
        console.error("[AppAttestVerifier] unexpected attestation fmt")
        return null
      }
      const { attStmt, authData } = decoded
      const x5c: Uint8Array[] = attStmt?.x5c

      if (!x5c || x5c.length < 2 || !authData) {
        console.error("[AppAttestVerifier] Invalid attestation structure: missing x5c or authData")
        return null
      }

      // 2. Verify the certificate chain (leaf → intermediate → Apple Root CA)
      //    and that both certs are within their validity windows.
      const leafCert = new X509Certificate(Buffer.from(x5c[0]))
      const intermediateCert = new X509Certificate(Buffer.from(x5c[1]))
      const rootCert = new X509Certificate(this.rootCaPem)

      if (!intermediateCert.verify(rootCert.publicKey)) {
        console.error("[AppAttestVerifier] Intermediate cert not signed by Apple Root CA")
        return null
      }
      if (!leafCert.verify(intermediateCert.publicKey)) {
        console.error("[AppAttestVerifier] Leaf cert not signed by intermediate CA")
        return null
      }
      // Use the validFrom/validTo strings (X509Certificate since Node 15.6) rather
      // than validFromDate/validToDate (Node 20.13+) — the repo supports Node >=20.10.
      // Fail closed if a window is unparseable.
      const now = Date.now()
      for (const cert of [leafCert, intermediateCert]) {
        const notBefore = Date.parse(cert.validFrom)
        const notAfter = Date.parse(cert.validTo)
        if (Number.isNaN(notBefore) || Number.isNaN(notAfter) || now < notBefore || now > notAfter) {
          console.error("[AppAttestVerifier] certificate outside its validity window")
          return null
        }
      }

      // 3. Parse authData: rpIdHash[0..32], flags[32], signCount[33..37],
      //    AAGUID[37..53], then attested credential data.
      const authDataBuf = Buffer.from(authData)
      if (authDataBuf.length < 55) {
        console.error("[AppAttestVerifier] authData too short")
        return null
      }
      if (!authDataBuf.subarray(0, 32).equals(this.rpIdHash)) {
        console.error("[AppAttestVerifier] rpIdHash mismatch")
        return null
      }
      // The attested-credential-data (AT) flag must be set on a registration.
      if ((authDataBuf[32] & 0x40) === 0) {
        console.error("[AppAttestVerifier] attested credential data (AT) flag not set")
        return null
      }
      // Pin the App Attest environment — reject development attestations in prod.
      if (!authDataBuf.subarray(37, 53).equals(this.expectedAaguid)) {
        console.error("[AppAttestVerifier] unexpected AAGUID (wrong App Attest environment)")
        return null
      }

      // 4. nonce = SHA-256(authData || clientDataHash). clientDataHash is already
      //    the 32-byte challenge digest, so concatenate it directly.
      const expectedNonce = createHash("sha256")
        .update(Buffer.concat([authDataBuf, clientDataHash]))
        .digest()

      // 5. Extract the nonce from the leaf cert's OID 1.2.840.113635.100.8.2.
      const extValue = extractOidExtension(leafCert, APPLE_CRED_CERT_EXTENSION_OID)
      if (!extValue) {
        console.error("[AppAttestVerifier] Could not extract nonce extension from leaf cert")
        return null
      }
      if (!extValue.equals(expectedNonce)) {
        console.error("[AppAttestVerifier] Nonce mismatch in attestation")
        return null
      }

      // 6. keyId must equal base64(SHA-256(leaf cert public key)).
      const leafPubKeyDer = leafCert.publicKey.export({ type: "spki", format: "der" })
      const rawPubKey = leafPubKeyDer.subarray(leafPubKeyDer.length - 65)
      const computedKeyId = createHash("sha256").update(rawPubKey).digest("base64")
      if (computedKeyId !== keyId) {
        console.error(
          `[AppAttestVerifier] keyId mismatch: computed=${computedKeyId}, provided=${keyId}`,
        )
        return null
      }

      return { publicKey: rawPubKey.toString("hex") }
    } catch (err) {
      console.error("[AppAttestVerifier] Attestation verification error:", err)
      return null
    }
  }

  /**
   * Verify an Apple App Attest assertion for `keyId` over `clientDataHash`.
   * Returns the assertion's signCount; the gate advances the counter via its
   * atomic CAS. Throws on verification failure, and propagates
   * `CredentialStoreUnavailable` from the key lookup below.
   */
  async verifyAssertion(
    keyId: string,
    assertion: string,
    clientDataHash: Buffer,
  ): Promise<{ signCount: number }> {
    if (this.testMode) {
      // The gate short-circuits IS_TEST_MODE before reaching the verifier, so
      // this branch is defensive only; signCount 0 fails the CAS closed if hit.
      return { signCount: 0 }
    }
    if (clientDataHash.length !== 32) {
      throw new Error("AppAttestVerifier: clientDataHash must be a 32-byte digest")
    }

    if (!this.store) {
      throw new Error("AppAttestVerifier: no store configured")
    }

    const record = await this.store.getByKeyId(keyId)
    if (!record) {
      throw new Error(`AppAttestVerifier: unknown keyId ${keyId}`)
    }

    // CBOR-decode the base64 assertion → { authenticatorData, signature }.
    const decoded = decode(Buffer.from(assertion, "base64"))
    const authenticatorData: Uint8Array = decoded.authenticatorData ?? decoded[1]
    const signature: Uint8Array = decoded.signature ?? decoded[2]
    if (!authenticatorData || !signature) {
      throw new Error("AppAttestVerifier: missing authenticatorData or signature")
    }

    const authBuf = Buffer.from(authenticatorData)
    if (authBuf.length < 37) {
      throw new Error("AppAttestVerifier: authenticatorData too short")
    }

    // rpIdHash binds the assertion to this app id. ens-gateway checks it for
    // attestation but not assertion — enforce it here, before the signature.
    if (!authBuf.subarray(0, 32).equals(this.rpIdHash)) {
      throw new Error("AppAttestVerifier: rpIdHash mismatch")
    }

    // signCount is bytes 33-36, big-endian uint32.
    const signCount = new DataView(authBuf.buffer, authBuf.byteOffset + 33, 4).getUint32(0, false)

    // nonce = SHA-256(authenticatorData || clientDataHash); clientDataHash is the
    // gate's 32-byte digest, concatenated directly.
    const nonce = createHash("sha256")
      .update(Buffer.concat([authBuf, clientDataHash]))
      .digest()

    // Apple's Secure Enclave signs SHA-256(nonce), so noble must prehash (its
    // default treats the second arg as the final digest).
    const publicKeyHex = record.publicKey.startsWith("0x")
      ? record.publicKey.slice(2)
      : record.publicKey
    const valid = p256.verify(signature, nonce, Buffer.from(publicKeyHex, "hex"), { prehash: true })
    if (!valid) {
      throw new Error("AppAttestVerifier: signature verification failed")
    }

    return { signCount }
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Extract the nonce from a leaf certificate's Apple credential extension.
 *
 * The extension (OID 1.2.840.113635.100.8.2) contains ASN.1:
 *   SEQUENCE { SEQUENCE { [1] EXPLICIT OCTET STRING (the nonce) } }
 * Node's X509Certificate doesn't expose arbitrary extensions, so parse the raw
 * DER to find the inner OCTET STRING.
 */
function extractOidExtension(cert: X509Certificate, oid: string): Buffer | null {
  try {
    const certDer = cert.raw
    const oidDer = encodeOid(oid)

    const oidIndex = findBytes(certDer, oidDer)
    if (oidIndex < 0) return null

    let pos = oidIndex + oidDer.length

    // Skip the boolean (critical flag) if present: tag 0x01, length 0x01, value.
    if (certDer[pos] === 0x01) {
      pos += 3
    }

    // OCTET STRING (tag 0x04) wrapping the extension value.
    if (certDer[pos] !== 0x04) return null
    pos++
    const { bytesRead: outerLenBytes } = readAsn1Length(certDer, pos)
    pos += outerLenBytes

    // Extension value: SEQUENCE { [1] EXPLICIT OCTET_STRING(nonce) }.
    if (certDer[pos] !== 0x30) return null
    pos++
    const { bytesRead: seqLenBytes } = readAsn1Length(certDer, pos)
    pos += seqLenBytes

    // [1] EXPLICIT (context-specific, constructed, tag 1 = 0xA1).
    if (certDer[pos] !== 0xa1) return null
    pos++
    const { bytesRead: ctxLenBytes } = readAsn1Length(certDer, pos)
    pos += ctxLenBytes

    // OCTET STRING containing the nonce.
    if (certDer[pos] !== 0x04) return null
    pos++
    const { length: nonceLen, bytesRead: nonceLenBytes } = readAsn1Length(certDer, pos)
    pos += nonceLenBytes

    return Buffer.from(certDer.subarray(pos, pos + nonceLen))
  } catch (err) {
    console.error("[extractOidExtension] Exception during parsing:", err)
    return null
  }
}

/** Encode a dotted OID string to DER bytes (with the 0x06 tag + length). */
function encodeOid(oid: string): Buffer {
  const parts = oid.split(".").map(Number)
  const bytes: number[] = []
  // The first two components are encoded as 40 * first + second.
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

/** Find a byte sequence within a buffer; returns its index or -1. */
function findBytes(haystack: Uint8Array, needle: Buffer): number {
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer
    }
    return i
  }
  return -1
}

/** Read an ASN.1 DER length at `pos`. Returns { length, bytesRead }. */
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
