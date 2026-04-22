import { describe, it, expect, beforeAll } from "vitest";
import { ApprovalSigner } from "../../src/appAttest/approvalSigner.js";
import { Schnorr } from "@aztec/foundation/crypto/schnorr";
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin";
import { createHash } from "crypto";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { Fr } from "@aztec/foundation/curves/bn254";
const __dirname = dirname(fileURLToPath(import.meta.url));
// Same test private key as in generate-app-attest-fixtures.mjs
const BACKEND_PRIVATE_KEY_BYTES = Buffer.from([
    0x0b, 0x9b, 0x3a, 0xde, 0xe6, 0xb3, 0xd8, 0x1b, 0x28, 0xa0, 0x88, 0x6b, 0x2a, 0x84, 0x15, 0xc7,
    0xda, 0x31, 0x29, 0x1a, 0x5e, 0x96, 0xbb, 0x7a, 0x56, 0x63, 0x9e, 0x17, 0x7d, 0x30, 0x1b, 0xeb,
]);
describe("approvalSigner", () => {
    let signer;
    let schnorr;
    beforeAll(() => {
        signer = new ApprovalSigner(BACKEND_PRIVATE_KEY_BYTES);
        schnorr = new Schnorr();
    });
    it("should produce a 64-byte signature", async () => {
        const userIdHash = createHash("sha256").update("test-device-001").digest();
        const tpkMHash = createHash("sha256").update("test-tpk-m-hash").digest();
        const userIdField = Fr.fromBufferReduce(Buffer.from(userIdHash));
        const tpkMField = Fr.fromBufferReduce(Buffer.from(tpkMHash));
        const sig = await signer.signApproval(20260308, 0, userIdField, tpkMField);
        expect(sig.length).toBe(64);
    });
    it("should produce verifiable signatures", async () => {
        const userIdHash = createHash("sha256").update("test-device-001").digest();
        const tpkMHash = createHash("sha256").update("test-tpk-m-hash").digest();
        const date = 20260308;
        const txIndex = 0;
        const sig = await signer.signApproval(date, txIndex, userIdHash, tpkMHash);
        // Reconstruct the hash the same way
        const hash = await ApprovalSigner.computeApprovalHash(date, txIndex, userIdHash, tpkMHash);
        // Verify with Schnorr
        const privKey = GrumpkinScalar.fromBuffer(BACKEND_PRIVATE_KEY_BYTES);
        const computedPubKey = await schnorr.computePublicKey(privKey);
        // Construct a SchnorrSignature from the buffer
        const { SchnorrSignature } = await import("@aztec/foundation/crypto/schnorr");
        const schnorrSig = SchnorrSignature.fromBuffer(sig);
        const verified = await schnorr.verifySignature(hash, computedPubKey, schnorrSig);
        expect(verified).toBe(true);
    });
    it("should match Noir fixture format", async () => {
        // Load the Noir test fixture to cross-validate
        const noirFixturePath = join(__dirname, "../../../../sdk/test/app-attest/debug-app-attest-valid.json");
        let noirFixture;
        try {
            noirFixture = JSON.parse(readFileSync(noirFixturePath, "utf-8"));
        }
        catch {
            // Fixture may not exist yet if Noir tests haven't been run; skip
            console.log("Skipping Noir fixture cross-validation (fixture not found)");
            return;
        }
        const userIdHash = createHash("sha256").update("test-device-001").digest();
        const tpkMHash = createHash("sha256").update("test-tpk-m-hash").digest();
        const date = noirFixture.date;
        const txIndex = noirFixture.tx_index;
        // Compute the Poseidon2 hash
        const hash = await ApprovalSigner.computeApprovalHash(date, txIndex, userIdHash, tpkMHash);
        // Verify the hash matches
        expect(Array.from(hash)).toEqual(noirFixture.hash);
        // Verify public key matches
        const pubKey = await signer.getPublicKey();
        expect(Array.from(pubKey.x)).toEqual(noirFixture.backend_pub_key_x);
        expect(Array.from(pubKey.y)).toEqual(noirFixture.backend_pub_key_y);
    });
    it("should produce different signatures for different date values", async () => {
        const userIdHash = createHash("sha256").update("test-device-001").digest();
        const tpkMHash = createHash("sha256").update("test-tpk-m-hash").digest();
        const sig1 = await signer.signApproval(20260308, 0, userIdHash, tpkMHash);
        const sig2 = await signer.signApproval(20260309, 0, userIdHash, tpkMHash);
        expect(sig1.equals(sig2)).toBe(false);
    });
    it("should produce different signatures for different tx indices", async () => {
        const userIdHash = createHash("sha256").update("test-device-001").digest();
        const tpkMHash = createHash("sha256").update("test-tpk-m-hash").digest();
        const sig1 = await signer.signApproval(20260308, 0, userIdHash, tpkMHash);
        const sig2 = await signer.signApproval(20260308, 1, userIdHash, tpkMHash);
        expect(sig1.equals(sig2)).toBe(false);
    });
});
//# sourceMappingURL=approvalSigner.test.js.map