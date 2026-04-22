/**
 * AppAttestVerifier — Verifies Apple App Attest attestations.
 *
 * Copied from ens-gateway/src/services/AppAttestVerifier.ts.
 * Only verifyAttestation() is used by sender-discovery (not verifyAssertion).
 *
 * Attestation verification:
 *   1. CBOR-decode the base64 attestation -> { fmt, attStmt: { x5c, receipt }, authData }
 *   2. Verify x5c certificate chain against Apple's App Attest Root CA
 *   3. Verify rpIdHash in authData matches SHA-256(AppID)
 *   4. Compute nonce = SHA-256(authData + clientDataHash), verify in leaf cert OID 1.2.840.113635.100.8.2
 *   5. Extract P256 public key from leaf certificate
 */
import { createHash, X509Certificate } from "node:crypto";
import { decode } from "cbor-x";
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
    rootCaPem;
    rpIdHash;
    constructor(testMode = false, opts) {
        this.testMode = testMode;
        this.rootCaPem = opts?.rootCaPem ?? APPLE_APP_ATTEST_ROOT_CA_PEM;
        this.rpIdHash = createHash("sha256").update(opts?.appId ?? APP_ID).digest();
    }
    /**
     * Verify an Apple App Attest attestation object.
     *
     * @param attestation  Base64-encoded CBOR attestation from DCAppAttestService.attestKey
     * @param clientDataHash  Hex-encoded SHA-256 hash of the challenge data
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
            // 2. Verify the certificate chain: leaf -> intermediate -> Apple Root CA
            const leafCert = new X509Certificate(Buffer.from(x5c[0]));
            const intermediateCert = new X509Certificate(Buffer.from(x5c[1]));
            const rootCert = new X509Certificate(this.rootCaPem);
            if (!intermediateCert.verify(rootCert.publicKey)) {
                console.error("[AppAttestVerifier] Intermediate cert not signed by Apple Root CA");
                return null;
            }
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
            const extValue = extractOidExtension(leafCert, APPLE_CRED_CERT_EXTENSION_OID);
            if (!extValue) {
                console.error("[AppAttestVerifier] Could not extract nonce extension from leaf cert");
                return null;
            }
            if (!extValue.equals(expectedNonce)) {
                console.error("[AppAttestVerifier] Nonce mismatch in attestation");
                return null;
            }
            // 6. Verify the keyId matches the SHA-256 of the public key
            const leafPubKeyDer = leafCert.publicKey.export({ type: "spki", format: "der" });
            const rawPubKey = leafPubKeyDer.subarray(leafPubKeyDer.length - 65);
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
    isEnabled() {
        return !this.testMode;
    }
}
// ── Helpers ──────────────────────────────────────────────────────────────────
/**
 * Extract the nonce value from a leaf certificate's Apple credential extension.
 */
function extractOidExtension(cert, oid) {
    try {
        const certDer = cert.raw;
        const oidDer = encodeOid(oid);
        const oidIndex = findBytes(certDer, oidDer);
        if (oidIndex < 0)
            return null;
        let pos = oidIndex + oidDer.length;
        // Skip boolean (critical flag) if present
        if (certDer[pos] === 0x01) {
            pos += 3;
        }
        // OCTET STRING wrapping the extension value
        if (certDer[pos] !== 0x04)
            return null;
        pos++;
        const { bytesRead: outerLenBytes } = readAsn1Length(certDer, pos);
        pos += outerLenBytes;
        // Outer SEQUENCE
        if (certDer[pos] !== 0x30)
            return null;
        pos++;
        const { bytesRead: seqLenBytes } = readAsn1Length(certDer, pos);
        pos += seqLenBytes;
        // Inner SEQUENCE
        if (certDer[pos] !== 0x30)
            return null;
        pos++;
        const { bytesRead: innerSeqLenBytes } = readAsn1Length(certDer, pos);
        pos += innerSeqLenBytes;
        // [1] EXPLICIT (context-specific, constructed, tag 1 = 0xA1)
        if (certDer[pos] !== 0xa1)
            return null;
        pos++;
        const { bytesRead: ctxLenBytes } = readAsn1Length(certDer, pos);
        pos += ctxLenBytes;
        // OCTET STRING containing the nonce
        if (certDer[pos] !== 0x04)
            return null;
        pos++;
        const { length: nonceLen, bytesRead: nonceLenBytes } = readAsn1Length(certDer, pos);
        pos += nonceLenBytes;
        return Buffer.from(certDer.subarray(pos, pos + nonceLen));
    }
    catch {
        return null;
    }
}
function encodeOid(oid) {
    const parts = oid.split(".").map(Number);
    const bytes = [];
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
    return Buffer.from([0x06, bytes.length, ...bytes]);
}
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