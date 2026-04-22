#!/usr/bin/env npx tsx
/**
 * Generate a self-signed test certificate chain and Apple App Attest attestation objects.
 *
 * Produces JSON fixture files in test/appAttest/fixtures/:
 *   - test-root-ca.json          (DER-encoded root CA as number array)
 *   - test-attestation-valid.json
 *   - test-attestation-wrong-nonce.json
 *   - test-attestation-bad-chain.json
 *
 * Usage: npx tsx packages/backend/fees/scripts/generateTestCertChain.ts
 */
// THIS AINT NEEDED ATM
import * as crypto from "crypto";
import { writeFileSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { encode } from "cbor-x";
const __dirname = dirname(fileURLToPath(import.meta.url));
const fixtureDir = join(__dirname, "..", "test", "appAttest", "fixtures");
mkdirSync(fixtureDir, { recursive: true });
// Apple's nonce extension OID
const APPLE_NONCE_OID = "1.2.840.113635.100.8.2";
// Test RP ID
const TEST_RP_ID = "TESTTEAM.com.obsidion.wallet";
// Development AAGUID
const DEV_AAGUID = Buffer.from("appattestdevelop", "utf-8"); // 16 bytes
// Test challenge
const TEST_CHALLENGE = Buffer.from("test-challenge-12345");
/**
 * Generate an EC P-256 key pair.
 */
function generateP256KeyPair() {
    return crypto.generateKeyPairSync("ec", {
        namedCurve: "P-256",
    });
}
/**
 * Create a DER-encoded X.509 certificate using raw ASN.1 construction.
 * This avoids any external dependencies for cert generation in tests.
 */
// ASN.1 DER encoding helpers
function derLength(len) {
    if (len < 0x80)
        return Buffer.from([len]);
    if (len < 0x100)
        return Buffer.from([0x81, len]);
    return Buffer.from([0x82, (len >> 8) & 0xff, len & 0xff]);
}
function derSequence(...items) {
    const content = Buffer.concat(items);
    return Buffer.concat([Buffer.from([0x30]), derLength(content.length), content]);
}
function derSet(...items) {
    const content = Buffer.concat(items);
    return Buffer.concat([Buffer.from([0x31]), derLength(content.length), content]);
}
function derOid(oid) {
    const parts = oid.split(".").map(Number);
    const bytes = [40 * parts[0] + parts[1]];
    for (let i = 2; i < parts.length; i++) {
        let val = parts[i];
        if (val === 0) {
            bytes.push(0);
        }
        else {
            const encoded = [];
            while (val > 0) {
                encoded.unshift(val & 0x7f);
                val >>= 7;
            }
            for (let j = 0; j < encoded.length - 1; j++) {
                encoded[j] |= 0x80;
            }
            bytes.push(...encoded);
        }
    }
    return Buffer.concat([Buffer.from([0x06]), derLength(bytes.length), Buffer.from(bytes)]);
}
function derInteger(value) {
    if (typeof value === "number") {
        if (value === 0)
            return Buffer.from([0x02, 0x01, 0x00]);
        const hex = value.toString(16);
        const padded = hex.length % 2 ? "0" + hex : hex;
        let buf = Buffer.from(padded, "hex");
        if (buf[0] & 0x80)
            buf = Buffer.concat([Buffer.from([0x00]), buf]);
        return Buffer.concat([Buffer.from([0x02]), derLength(buf.length), buf]);
    }
    // Buffer
    let buf = value;
    if (buf[0] & 0x80)
        buf = Buffer.concat([Buffer.from([0x00]), buf]);
    return Buffer.concat([Buffer.from([0x02]), derLength(buf.length), buf]);
}
function derBigInteger(buf) {
    let b = buf;
    if (b[0] & 0x80)
        b = Buffer.concat([Buffer.from([0x00]), b]);
    return Buffer.concat([Buffer.from([0x02]), derLength(b.length), b]);
}
function derBitString(data) {
    // Bit string: 0x03 + length + unused_bits(0) + data
    const content = Buffer.concat([Buffer.from([0x00]), data]);
    return Buffer.concat([Buffer.from([0x03]), derLength(content.length), content]);
}
function derOctetString(data) {
    return Buffer.concat([Buffer.from([0x04]), derLength(data.length), data]);
}
function derUtf8String(str) {
    const buf = Buffer.from(str, "utf-8");
    return Buffer.concat([Buffer.from([0x0c]), derLength(buf.length), buf]);
}
function derPrintableString(str) {
    const buf = Buffer.from(str, "ascii");
    return Buffer.concat([Buffer.from([0x13]), derLength(buf.length), buf]);
}
function derExplicit(tag, data) {
    return Buffer.concat([Buffer.from([0xa0 | tag]), derLength(data.length), data]);
}
function derBoolean(value) {
    return Buffer.from([0x01, 0x01, value ? 0xff : 0x00]);
}
// OIDs
const OID_ECDSA_SHA256 = "1.2.840.10045.4.3.2";
const OID_EC_PUBLIC_KEY = "1.2.840.10045.2.1";
const OID_P256 = "1.2.840.10045.3.1.7";
const OID_COMMON_NAME = "2.5.4.3";
const OID_BASIC_CONSTRAINTS = "2.5.29.19";
/**
 * Build a simple X.509 v3 certificate using raw ASN.1.
 */
function buildCertificate(opts) {
    // Algorithm identifier for ECDSA with SHA-256
    const algId = derSequence(derOid(OID_ECDSA_SHA256));
    // Serial number
    const serial = derInteger(opts.serialNumber);
    // Issuer
    const issuer = derSequence(derSet(derSequence(derOid(OID_COMMON_NAME), derPrintableString(opts.issuerCN))));
    // Validity (not before / not after) - use generalized time for simplicity
    const notBefore = Buffer.from([
        0x17,
        0x0d, // UTCTime, 13 bytes
        ...Buffer.from("250101000000Z", "ascii"),
    ]);
    const notAfter = Buffer.from([0x17, 0x0d, ...Buffer.from("350101000000Z", "ascii")]);
    const validity = derSequence(notBefore, notAfter);
    // Subject
    const subject = derSequence(derSet(derSequence(derOid(OID_COMMON_NAME), derPrintableString(opts.subjectCN))));
    // SubjectPublicKeyInfo - export from node:crypto
    const spkiDer = Buffer.from(opts.publicKey.export({ type: "spki", format: "der" }));
    // Extensions
    const extensionList = [];
    if (opts.isCA) {
        // Basic Constraints: CA=TRUE
        const bcValue = derSequence(derBoolean(true));
        const bcExt = derSequence(derOid(OID_BASIC_CONSTRAINTS), derBoolean(true), // critical
        derOctetString(bcValue));
        extensionList.push(bcExt);
    }
    if (opts.extensions) {
        extensionList.push(...opts.extensions);
    }
    // Build TBS (To Be Signed) Certificate
    const versionExplicit = derExplicit(0, derInteger(2)); // v3
    const tbsItems = [versionExplicit, serial, algId, issuer, validity, subject, spkiDer];
    if (extensionList.length > 0) {
        const extsSeq = derSequence(...extensionList);
        tbsItems.push(derExplicit(3, extsSeq));
    }
    const tbs = derSequence(...tbsItems);
    // Sign the TBS
    const signer = crypto.createSign("SHA256");
    signer.update(tbs);
    const signatureDer = signer.sign({ key: opts.signingKey, dsaEncoding: "ieee-p1363" });
    // Convert to DER-encoded signature (we need to re-encode as DER for the cert)
    // Actually the cert signature should be in DER format
    const signerDer2 = crypto.createSign("SHA256");
    signerDer2.update(tbs);
    const signatureDerFormat = signerDer2.sign({ key: opts.signingKey, dsaEncoding: "der" });
    const signatureBitString = derBitString(signatureDerFormat);
    // Complete certificate: SEQUENCE { tbs, signatureAlgorithm, signature }
    return derSequence(tbs, algId, signatureBitString);
}
/**
 * Build the Apple nonce extension for a leaf certificate.
 *
 * ASN.1 structure:
 *   SEQUENCE { SET { [1] EXPLICIT OCTET_STRING { nonce(32 bytes) } } }
 */
function buildAppleNonceExtension(nonce) {
    const octetStr = derOctetString(nonce);
    const explicit1 = derExplicit(1, octetStr);
    const set = derSet(explicit1);
    const seq = derSequence(set);
    return derSequence(derOid(APPLE_NONCE_OID), derOctetString(seq));
}
/**
 * Build the authData for an Apple App Attest attestation.
 *
 * Layout:
 *   rpIdHash(32) + flags(1) + signCount(4) + aaguid(16) + credIdLen(2) + credId(32)
 */
function buildAuthData(rpId, aaguid, credentialId) {
    const rpIdHash = crypto.createHash("sha256").update(rpId).digest();
    const flags = Buffer.from([0x41]); // AT (attested credential data) + UP (user present)
    const signCount = Buffer.alloc(4, 0); // 0 for attestation
    const credIdLen = Buffer.alloc(2);
    credIdLen.writeUInt16BE(credentialId.length);
    return Buffer.concat([rpIdHash, flags, signCount, aaguid, credIdLen, credentialId]);
}
/**
 * Build a CBOR-encoded Apple App Attest attestation object.
 */
function buildAttestationObject(authData, certChainDer) {
    const attestObj = {
        fmt: "apple-appattest",
        attStmt: {
            x5c: certChainDer,
        },
        authData,
    };
    return Buffer.from(encode(attestObj));
}
// ==================== Main ====================
console.log("Generating test certificate chain and attestation fixtures...");
console.log("=".repeat(60));
// 1. Generate key pairs
const rootKeyPair = generateP256KeyPair();
const intermediateKeyPair = generateP256KeyPair();
const leafKeyPair = generateP256KeyPair();
const badRootKeyPair = generateP256KeyPair(); // for bad chain test
// 2. Compute deviceId = SHA256(uncompressed P256 pubkey from leaf cert)
// Extract the raw EC point from the SPKI DER encoding
// SPKI for P-256: 26 bytes header + 65 bytes point (0x04 || x || y)
function extractRawPoint(publicKey) {
    const spkiDer = Buffer.from(publicKey.export({ type: "spki", format: "der" }));
    return spkiDer.subarray(spkiDer.length - 65);
}
const rawPoint = extractRawPoint(leafKeyPair.publicKey);
const deviceId = crypto.createHash("sha256").update(rawPoint).digest();
// 3. Build authData
const authData = buildAuthData(TEST_RP_ID, DEV_AAGUID, deviceId);
// 4. Compute nonce = SHA256(authData || SHA256(challenge))
const challengeHash = crypto.createHash("sha256").update(TEST_CHALLENGE).digest();
const nonceInput = Buffer.concat([authData, challengeHash]);
const nonce = crypto.createHash("sha256").update(nonceInput).digest();
// 5. Build certificates
// Root CA (self-signed)
const rootCert = buildCertificate({
    serialNumber: 1,
    issuerCN: "Test Root CA",
    subjectCN: "Test Root CA",
    publicKey: rootKeyPair.publicKey,
    signingKey: rootKeyPair.privateKey,
    isCA: true,
});
// Intermediate CA (signed by root)
const intermediateCert = buildCertificate({
    serialNumber: 2,
    issuerCN: "Test Root CA",
    subjectCN: "Test Intermediate CA",
    publicKey: intermediateKeyPair.publicKey,
    signingKey: rootKeyPair.privateKey,
    isCA: true,
});
// Leaf cert with nonce extension (signed by intermediate)
const leafCert = buildCertificate({
    serialNumber: 3,
    issuerCN: "Test Intermediate CA",
    subjectCN: "Test Leaf",
    publicKey: leafKeyPair.publicKey,
    signingKey: intermediateKeyPair.privateKey,
    extensions: [buildAppleNonceExtension(nonce)],
});
// Bad root (for bad chain test)
const badRootCert = buildCertificate({
    serialNumber: 1,
    issuerCN: "Bad Root CA",
    subjectCN: "Bad Root CA",
    publicKey: badRootKeyPair.publicKey,
    signingKey: badRootKeyPair.privateKey,
    isCA: true,
});
// 6. Build attestation objects
// Valid attestation
const validAttestation = buildAttestationObject(authData, [leafCert, intermediateCert]);
// Wrong nonce: use a different challenge
const wrongChallenge = Buffer.from("wrong-challenge-99999");
const wrongChallengeHash = crypto.createHash("sha256").update(wrongChallenge).digest();
const wrongNonceInput = Buffer.concat([authData, wrongChallengeHash]);
const wrongNonce = crypto.createHash("sha256").update(wrongNonceInput).digest();
const wrongNonceLeafCert = buildCertificate({
    serialNumber: 4,
    issuerCN: "Test Intermediate CA",
    subjectCN: "Test Leaf Wrong Nonce",
    publicKey: leafKeyPair.publicKey,
    signingKey: intermediateKeyPair.privateKey,
    extensions: [buildAppleNonceExtension(wrongNonce)],
});
const wrongNonceAttestation = buildAttestationObject(authData, [
    wrongNonceLeafCert,
    intermediateCert,
]);
// Bad chain: leaf signed by bad root's key, not intermediate
const badChainLeafKeyPair = generateP256KeyPair();
const badDeviceId = crypto
    .createHash("sha256")
    .update(extractRawPoint(badChainLeafKeyPair.publicKey))
    .digest();
const badAuthData = buildAuthData(TEST_RP_ID, DEV_AAGUID, badDeviceId);
const badNonceInput = Buffer.concat([badAuthData, challengeHash]);
const badNonce = crypto.createHash("sha256").update(badNonceInput).digest();
const badLeafCert = buildCertificate({
    serialNumber: 5,
    issuerCN: "Bad Root CA",
    subjectCN: "Test Leaf Bad Chain",
    publicKey: badChainLeafKeyPair.publicKey,
    signingKey: badRootKeyPair.privateKey, // signed by wrong CA
    extensions: [buildAppleNonceExtension(badNonce)],
});
// Attestation with leaf signed by bad root, but intermediate signed by good root
const badChainAttestation = buildAttestationObject(badAuthData, [badLeafCert, intermediateCert]);
// 7. Write fixtures
const fixtures = {
    "test-root-ca.json": {
        rootCaDer: Array.from(rootCert),
        description: "Self-signed P256 root CA for testing",
    },
    "test-attestation-valid.json": {
        attestationObject: Buffer.from(validAttestation).toString("base64"),
        challenge: TEST_CHALLENGE.toString("base64"),
        expectedDeviceId: deviceId.toString("hex"),
        expectedPublicKey: Array.from(rawPoint),
        rpId: TEST_RP_ID,
        aaguid: Array.from(DEV_AAGUID),
        description: "Valid Apple App Attest attestation",
    },
    "test-attestation-wrong-nonce.json": {
        attestationObject: Buffer.from(wrongNonceAttestation).toString("base64"),
        challenge: TEST_CHALLENGE.toString("base64"),
        rpId: TEST_RP_ID,
        aaguid: Array.from(DEV_AAGUID),
        description: "Attestation with wrong nonce (cert nonce doesn't match challenge)",
    },
    "test-attestation-bad-chain.json": {
        attestationObject: Buffer.from(badChainAttestation).toString("base64"),
        challenge: TEST_CHALLENGE.toString("base64"),
        rpId: TEST_RP_ID,
        aaguid: Array.from(DEV_AAGUID),
        description: "Attestation with invalid certificate chain (leaf not signed by trusted root chain)",
    },
};
for (const [filename, data] of Object.entries(fixtures)) {
    const filepath = join(fixtureDir, filename);
    writeFileSync(filepath, JSON.stringify(data, null, 2));
    console.log(`  Created: ${filename}`);
}
console.log(`\nAll fixtures written to ${fixtureDir}`);
console.log("=".repeat(60));
//# sourceMappingURL=generateTestCertChain.js.map