import { describe, it, expect, beforeAll } from "vitest";
import { QuoteSigner } from "../../src/quoteService/quoteSigner.js";
import { Schnorr, SchnorrSignature } from "@aztec/foundation/crypto/schnorr";
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin";
import { Fr } from "@aztec/foundation/curves/bn254";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
// Test private key (32 bytes)
const TEST_PRIVATE_KEY_BYTES = Buffer.from([
    0x0b, 0x9b, 0x3a, 0xde, 0xe6, 0xb3, 0xd8, 0x1b, 0x28, 0xa0, 0x88, 0x6b, 0x2a, 0x84, 0x15, 0xc7,
    0xda, 0x31, 0x29, 0x1a, 0x5e, 0x96, 0xbb, 0x7a, 0x56, 0x63, 0x9e, 0x17, 0x7d, 0x30, 0x1b, 0xeb,
]);
describe("QuoteSigner", () => {
    let signer;
    let schnorr;
    beforeAll(() => {
        signer = new QuoteSigner(TEST_PRIVATE_KEY_BYTES);
        schnorr = new Schnorr();
    });
    it("should produce a 64-byte signature", async () => {
        const sig = await signer.signQuote({
            fpcAddress: AztecAddress.fromBigInt(1n),
            acceptedAsset: AztecAddress.fromBigInt(2n),
            fjFeeAmount: 1000n,
            aaPaymentAmount: 1200n,
            validUntil: 1773100800n,
            userAddress: AztecAddress.fromBigInt(3n),
        });
        expect(sig.length).toBe(64);
    });
    it("should produce verifiable signatures", async () => {
        const params = {
            fpcAddress: AztecAddress.fromBigInt(100n),
            acceptedAsset: AztecAddress.fromBigInt(200n),
            fjFeeAmount: 5000n,
            aaPaymentAmount: 6000n,
            validUntil: 1773100800n,
            userAddress: AztecAddress.fromBigInt(300n),
        };
        const sig = await signer.signQuote(params);
        // Reconstruct the hash
        const quoteHash = await QuoteSigner.computeQuoteHash(params);
        // Verify with Schnorr
        const privKey = GrumpkinScalar.fromBuffer(TEST_PRIVATE_KEY_BYTES);
        const computedPubKey = await schnorr.computePublicKey(privKey);
        const schnorrSig = SchnorrSignature.fromBuffer(sig);
        const verified = await schnorr.verifySignature(quoteHash.toBuffer(), computedPubKey, schnorrSig);
        expect(verified).toBe(true);
    });
    it("should return public key as Fr values", async () => {
        const pk = await signer.getPublicKeyFr();
        expect(pk.x).toBeInstanceOf(Fr);
        expect(pk.y).toBeInstanceOf(Fr);
    });
    it("should produce different signatures for different amounts", async () => {
        const baseParams = {
            fpcAddress: AztecAddress.fromBigInt(1n),
            acceptedAsset: AztecAddress.fromBigInt(2n),
            fjFeeAmount: 1000n,
            aaPaymentAmount: 1200n,
            validUntil: 1773100800n,
            userAddress: AztecAddress.fromBigInt(3n),
        };
        const sig1 = await signer.signQuote(baseParams);
        const sig2 = await signer.signQuote({ ...baseParams, aaPaymentAmount: 1300n });
        expect(sig1.equals(sig2)).toBe(false);
    });
    it("should produce different signatures for different users", async () => {
        const baseParams = {
            fpcAddress: AztecAddress.fromBigInt(1n),
            acceptedAsset: AztecAddress.fromBigInt(2n),
            fjFeeAmount: 1000n,
            aaPaymentAmount: 1200n,
            validUntil: 1773100800n,
            userAddress: AztecAddress.fromBigInt(3n),
        };
        const sig1 = await signer.signQuote(baseParams);
        const sig2 = await signer.signQuote({ ...baseParams, userAddress: AztecAddress.fromBigInt(4n) });
        expect(sig1.equals(sig2)).toBe(false);
    });
    it("should compute deterministic quote hashes", async () => {
        const params = {
            fpcAddress: AztecAddress.fromBigInt(1n),
            acceptedAsset: AztecAddress.fromBigInt(2n),
            fjFeeAmount: 1000n,
            aaPaymentAmount: 1200n,
            validUntil: 1773100800n,
            userAddress: AztecAddress.fromBigInt(3n),
        };
        const hash1 = await QuoteSigner.computeQuoteHash(params);
        const hash2 = await QuoteSigner.computeQuoteHash(params);
        expect(hash1.toString()).toBe(hash2.toString());
    });
});
//# sourceMappingURL=quoteSigner.test.js.map