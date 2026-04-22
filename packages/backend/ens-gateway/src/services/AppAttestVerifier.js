/**
 * AppAttestVerifier — Verifies Apple App Attest attestations and assertions.
 *
 * Attestation verification (verifyAttestation):
 *   1. CBOR-decode the base64 attestation → { fmt, attStmt: { x5c, receipt }, authData }
 *   2. Verify x5c certificate chain against Apple's App Attest Root CA
 *   3. Verify rpIdHash in authData matches SHA-256(AppID)
 *   4. Compute nonce = SHA-256(authData + clientDataHash), verify in leaf cert OID 1.2.840.113635.100.8.2
 *   5. Extract P256 public key from leaf certificate
 *
 * Assertion verification (verifyAssertion):
 *   1. CBOR-decode the base64 assertion → { signature, authenticatorData }
 *   2. Parse authenticatorData → extract counter
 *   3. Compute nonce = SHA-256(authenticatorData || clientDataHash)
 *   4. Verify P256 signature over nonce using stored public key
 *   5. Validate counter > stored counter, update store
 */
import { createHash, X509Certificate } from "node:crypto";
import { decode } from "cbor-x";
import { p256 } from "@noble/curves/p256";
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
-----END CERTIFICATE-----`;
// ── App Attest rpIdHash ──────────────────────────────────────────────────────
const APP_ID = "YL5MS3Z639.xyz.obsidion.mobile";
const RP_ID_HASH = createHash("sha256").update(APP_ID).digest();
// ── OID for Apple nonce extension ────────────────────────────────────────────
const APPLE_CRED_CERT_EXTENSION_OID = "1.2.840.113635.100.8.2";
export class AppAttestVerifier {
    testMode;
    store;
    rootCaPem;
    rpIdHash;
    constructor(testMode = false, store = null, opts) {
        this.testMode = testMode;
        this.store = store;
        this.rootCaPem = opts?.rootCaPem ?? APPLE_APP_ATTEST_ROOT_CA_PEM;
        this.rpIdHash = createHash("sha256")
            .update(opts?.appId ?? APP_ID)
            .digest();
    }
    /**
     * Verify an Apple App Attest attestation object.
     *
     * @param attestation  Base64-encoded CBOR attestation from DCAppAttestService.attestKey
     * @param clientDataHash  Hex-encoded SHA-256 hash of the challenge data (l2Address)
     * @param keyId  The key identifier from DCAppAttestService.generateKey
     * @returns  { publicKey } on success (hex string of uncompressed P256 key), null on failure
     */
    async verifyAttestation(attestation, clientDataHash, keyId) {
        if (this.testMode) {
            return { publicKey: "04" + "00".repeat(64) };
        }
        try {
            // 1. CBOR-decode the base64 attestation object
            const attestBuf = Buffer.from(attestation, "base64");
            const decoded = decode(attestBuf);
            const { attStmt, authData } = decoded;
            const x5c = attStmt?.x5c;
            if (!x5c || x5c.length < 2 || !authData) {
                console.error("[AppAttestVerifier] Invalid attestation structure: missing x5c or authData");
                return null;
            }
            // 2. Verify the certificate chain: leaf → intermediate → Apple Root CA
            const leafCert = new X509Certificate(Buffer.from(x5c[0]));
            const intermediateCert = new X509Certificate(Buffer.from(x5c[1]));
            const rootCert = new X509Certificate(this.rootCaPem);
            // Verify intermediate is signed by root
            if (!intermediateCert.verify(rootCert.publicKey)) {
                console.error("[AppAttestVerifier] Intermediate cert not signed by Apple Root CA");
                return null;
            }
            // Verify leaf is signed by intermediate
            if (!leafCert.verify(intermediateCert.publicKey)) {
                console.error("[AppAttestVerifier] Leaf cert not signed by intermediate CA");
                return null;
            }
            // 3. Verify rpIdHash in authData[0..31]
            const authDataBuf = Buffer.from(authData);
            if (authDataBuf.length < 37) {
                console.error("[AppAttestVerifier] authData too short");
                return null;
            }
            const rpIdHashFromAuth = authDataBuf.subarray(0, 32);
            if (!rpIdHashFromAuth.equals(this.rpIdHash)) {
                console.error("[AppAttestVerifier] rpIdHash mismatch");
                return null;
            }
            // 4. Compute nonce = SHA-256(authData || clientDataHash)
            const clientDataHashBuf = Buffer.from(clientDataHash, "hex");
            const nonceData = Buffer.concat([authDataBuf, clientDataHashBuf]);
            const expectedNonce = createHash("sha256").update(nonceData).digest();
            // 5. Extract nonce from leaf cert's extension OID 1.2.840.113635.100.8.2
            //    The extension value is ASN.1: SEQUENCE { SEQUENCE { [1] OCTET_STRING(nonce) } }
            const extValue = extractOidExtension(leafCert, APPLE_CRED_CERT_EXTENSION_OID);
            if (!extValue) {
                console.error("[AppAttestVerifier] Could not extract nonce extension from leaf cert");
                return null;
            }
            if (!extValue.equals(expectedNonce)) {
                console.error("[AppAttestVerifier] Nonce mismatch in attestation");
                return null;
            }
            // 6. Verify the keyId matches the SHA-256 of the public key in the credential
            //    authData contains the attested credential data after the first 37 bytes
            //    Format: [aaguid(16)] [credIdLen(2)] [credId(credIdLen)] [pubkey(COSE)]
            //    We verify that SHA-256(leaf cert public key) matches keyId
            const leafPubKeyDer = leafCert.publicKey.export({ type: "spki", format: "der" });
            // Extract raw P256 public key (last 65 bytes of the SPKI DER for uncompressed P256)
            const rawPubKey = leafPubKeyDer.subarray(leafPubKeyDer.length - 65);
            // Verify keyId = SHA-256(rawPubKey) encoded as base64
            const computedKeyId = createHash("sha256").update(rawPubKey).digest("base64");
            if (computedKeyId !== keyId) {
                console.error(`[AppAttestVerifier] keyId mismatch: computed=${computedKeyId}, provided=${keyId}`);
                return null;
            }
            // 7. Return the public key as hex
            const publicKeyHex = rawPubKey.toString("hex");
            return { publicKey: publicKeyHex };
        }
        catch (err) {
            console.error("[AppAttestVerifier] Attestation verification error:", err);
            return null;
        }
    }
    async verifyAssertion(assertion, clientDataHash, keyId) {
        if (this.testMode) {
            return true;
        }
        if (!this.store) {
            console.error("[AppAttestVerifier] No AppAttestStore configured");
            return false;
        }
        // 1. Look up stored record for this keyId
        const record = await this.store.getByKeyId(keyId);
        if (!record) {
            console.error(`[AppAttestVerifier] Unknown keyId: ${keyId}`);
            return false;
        }
        try {
            // 2. CBOR-decode the base64 assertion
            const assertionBuf = Buffer.from(assertion, "base64");
            const decoded = decode(assertionBuf);
            const authenticatorData = decoded.authenticatorData ?? decoded[1];
            const signature = decoded.signature ?? decoded[2];
            if (!authenticatorData || !signature) {
                console.error("[AppAttestVerifier] Missing authenticatorData or signature in assertion");
                return false;
            }
            // 3. Parse counter from authenticatorData (bytes 33-36, big-endian uint32)
            if (authenticatorData.length < 37) {
                console.error("[AppAttestVerifier] authenticatorData too short");
                return false;
            }
            const counterView = new DataView(authenticatorData.buffer, authenticatorData.byteOffset + 33, 4);
            const counter = counterView.getUint32(0, false); // big-endian
            // 4. Validate counter increment
            if (counter <= record.counter) {
                console.error(`[AppAttestVerifier] Counter replay: got ${counter}, stored ${record.counter}`);
                return false;
            }
            // 5. Compute nonce = SHA-256(authenticatorData || clientDataHash)
            const clientDataHashBuf = Buffer.from(clientDataHash, "hex");
            const nonceInput = Buffer.concat([Buffer.from(authenticatorData), clientDataHashBuf]);
            const nonce = createHash("sha256").update(nonceInput).digest();
            // 6. Verify P256 signature over nonce
            // Apple uses DER-encoded ECDSA signatures
            const publicKeyHex = record.publicKey.startsWith("0x")
                ? record.publicKey.slice(2)
                : record.publicKey;
            const publicKeyBytes = Buffer.from(publicKeyHex, "hex");
            const valid = p256.verify(signature, nonce, publicKeyBytes);
            if (!valid) {
                console.error("[AppAttestVerifier] Signature verification failed");
                return false;
            }
            // 7. Update stored counter
            await this.store.updateCounter(keyId, counter);
            return true;
        }
        catch (err) {
            console.error("[AppAttestVerifier] Verification error:", err);
            return false;
        }
    }
    isEnabled() {
        return !this.testMode;
    }
}
// ── Helpers ──────────────────────────────────────────────────────────────────
/**
 * Extract the nonce value from a leaf certificate's Apple credential extension.
 *
 * The extension with OID 1.2.840.113635.100.8.2 contains ASN.1:
 *   SEQUENCE {
 *     SEQUENCE {
 *       [1] EXPLICIT OCTET STRING (the nonce)
 *     }
 *   }
 *
 * We parse the DER manually to extract the inner OCTET STRING.
 */
function extractOidExtension(cert, oid) {
    try {
        // Node.js X509Certificate doesn't expose arbitrary extensions directly,
        // so we parse the raw DER of the certificate to find the extension.
        const certDer = cert.raw;
        // Convert OID string to DER-encoded OID bytes
        const oidDer = encodeOid(oid);
        // Find the OID in the certificate DER
        const oidIndex = findBytes(certDer, oidDer);
        if (oidIndex < 0)
            return null;
        // After the OID, there's an OCTET STRING wrapping the extension value.
        // We need to find the nonce within the ASN.1 structure.
        // Skip past the OID to the extension value
        let pos = oidIndex + oidDer.length;
        // Skip boolean (critical flag) if present: tag 0x01, length 0x01, value
        if (certDer[pos] === 0x01) {
            pos += 3;
        }
        // Next should be OCTET STRING (tag 0x04) wrapping the extension value
        if (certDer[pos] !== 0x04)
            return null;
        pos++;
        const { length: outerLen, bytesRead: outerLenBytes } = readAsn1Length(certDer, pos);
        pos += outerLenBytes;
        // The extension value is: SEQUENCE { [1] EXPLICIT OCTET_STRING(nonce) }
        // Parse outer SEQUENCE
        if (certDer[pos] !== 0x30) {
            return null;
        }
        pos++;
        const { bytesRead: seqLenBytes } = readAsn1Length(certDer, pos);
        pos += seqLenBytes;
        // Parse [1] EXPLICIT (context-specific, constructed, tag 1 = 0xA1)
        if (certDer[pos] !== 0xa1) {
            return null;
        }
        pos++;
        const { bytesRead: ctxLenBytes } = readAsn1Length(certDer, pos);
        pos += ctxLenBytes;
        // Parse OCTET STRING containing the nonce
        if (certDer[pos] !== 0x04) {
            return null;
        }
        pos++;
        const { length: nonceLen, bytesRead: nonceLenBytes } = readAsn1Length(certDer, pos);
        pos += nonceLenBytes;
        return Buffer.from(certDer.subarray(pos, pos + nonceLen));
    }
    catch (err) {
        console.error("[extractOidExtension] Exception during parsing:", err);
        return null;
    }
}
/** Encode a dotted OID string to DER bytes (without tag/length wrapper). */
function encodeOid(oid) {
    const parts = oid.split(".").map(Number);
    const bytes = [];
    // First two components are encoded as 40*first + second
    bytes.push(40 * parts[0] + parts[1]);
    for (let i = 2; i < parts.length; i++) {
        let val = parts[i];
        if (val < 128) {
            bytes.push(val);
        }
        else {
            const encoded = [];
            encoded.push(val & 0x7f);
            val >>= 7;
            while (val > 0) {
                encoded.push((val & 0x7f) | 0x80);
                val >>= 7;
            }
            encoded.reverse();
            bytes.push(...encoded);
        }
    }
    // Wrap with OID tag (0x06) and length
    return Buffer.from([0x06, bytes.length, ...bytes]);
}
/** Find a byte sequence within a buffer, returns index or -1. */
function findBytes(haystack, needle) {
    outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
        for (let j = 0; j < needle.length; j++) {
            if (haystack[i + j] !== needle[j])
                continue outer;
        }
        return i;
    }
    return -1;
}
/** Read ASN.1 DER length at the given position. Returns { length, bytesRead }. */
function readAsn1Length(buf, pos) {
    const first = buf[pos];
    if (first < 0x80) {
        return { length: first, bytesRead: 1 };
    }
    const numBytes = first & 0x7f;
    let length = 0;
    for (let i = 0; i < numBytes; i++) {
        length = (length << 8) | buf[pos + 1 + i];
    }
    return { length, bytesRead: 1 + numBytes };
}
//# sourceMappingURL=AppAttestVerifier.js.map