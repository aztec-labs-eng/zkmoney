import { describe, it, expect, beforeAll } from "vitest";
import { QuoteSigner } from "../../src/quoteService/quoteSigner.js";
import { QuoteService } from "../../src/quoteService/quoteService.js";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { Schnorr, SchnorrSignature } from "@aztec/foundation/crypto/schnorr";
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin";
import { StaticPriceProvider } from "../../src/quoteService/priceProvider.js";
/**
 * Integration test for the FPCMultiAsset quote flow.
 *
 * Tests the full quote lifecycle:
 * 1. Create signer with a known key
 * 2. Generate a quote via QuoteService
 * 3. Verify the signature matches the computed hash
 *
 * Note: Full on-chain integration (deploy FPC, fund, send tx) requires
 * a running Aztec sandbox and is out of scope for this test file.
 */
// Test private key (32 bytes)
const TEST_PRIVATE_KEY_BYTES = Buffer.from([
    0x0b, 0x9b, 0x3a, 0xde, 0xe6, 0xb3, 0xd8, 0x1b, 0x28, 0xa0, 0x88, 0x6b, 0x2a, 0x84, 0x15, 0xc7,
    0xda, 0x31, 0x29, 0x1a, 0x5e, 0x96, 0xbb, 0x7a, 0x56, 0x63, 0x9e, 0x17, 0x7d, 0x30, 0x1b, 0xeb,
]);
describe("FPCMultiAsset Integration", () => {
    let signer;
    let service;
    let schnorr;
    const fpcAddress = AztecAddress.fromBigInt(100n);
    const usdcAddress = AztecAddress.fromBigInt(200n);
    const userAddress = AztecAddress.fromBigInt(300n);
    beforeAll(() => {
        signer = new QuoteSigner(TEST_PRIVATE_KEY_BYTES);
        service = new QuoteService(signer, fpcAddress, new StaticPriceProvider(1n, 1n), 100, 300);
        schnorr = new Schnorr();
    });
    it("should generate a quote and verify the signature end-to-end", async () => {
        const fjAmount = 10000n;
        // Generate quote
        const quote = await service.getQuote(userAddress, usdcAddress, fjAmount);
        // Verify amounts
        expect(BigInt(quote.fjAmount)).toBe(fjAmount);
        // 10000 * 1 * 10100 / (1 * 10000) = 10100
        expect(BigInt(quote.aaPaymentAmount)).toBe(10100n);
        expect(quote.acceptedAsset).toBe(usdcAddress.toString());
        // Reconstruct hash from quote params
        const quoteHash = await QuoteSigner.computeQuoteHash({
            fpcAddress,
            acceptedAsset: usdcAddress,
            fjFeeAmount: BigInt(quote.fjAmount),
            aaPaymentAmount: BigInt(quote.aaPaymentAmount),
            validUntil: BigInt(quote.validUntil),
            userAddress,
        });
        // Verify signature
        const sigBuffer = Buffer.from(quote.signature, "hex");
        const privKey = GrumpkinScalar.fromBuffer(TEST_PRIVATE_KEY_BYTES);
        const pubKey = await schnorr.computePublicKey(privKey);
        const schnorrSig = SchnorrSignature.fromBuffer(sigBuffer);
        const verified = await schnorr.verifySignature(quoteHash.toBuffer(), pubKey, schnorrSig);
        expect(verified).toBe(true);
    });
    it("should produce unique signatures for different users", async () => {
        const user1 = AztecAddress.fromBigInt(300n);
        const user2 = AztecAddress.fromBigInt(400n);
        const quote1 = await service.getQuote(user1, usdcAddress, 10000n);
        const quote2 = await service.getQuote(user2, usdcAddress, 10000n);
        expect(quote1.signature).not.toBe(quote2.signature);
    });
    it("should produce unique signatures for different assets", async () => {
        const asset1 = AztecAddress.fromBigInt(200n);
        const asset2 = AztecAddress.fromBigInt(201n);
        const quote1 = await service.getQuote(userAddress, asset1, 10000n);
        const quote2 = await service.getQuote(userAddress, asset2, 10000n);
        expect(quote1.signature).not.toBe(quote2.signature);
    });
    it("should produce public key matching the signing key", async () => {
        const pk = await signer.getPublicKey();
        expect(pk.x.length).toBe(32);
        expect(pk.y.length).toBe(32);
        // Verify independently
        const privKey = GrumpkinScalar.fromBuffer(TEST_PRIVATE_KEY_BYTES);
        const expectedPk = await schnorr.computePublicKey(privKey);
        const expectedBuf = expectedPk.toBuffer();
        expect(pk.x.equals(Buffer.from(expectedBuf.subarray(0, 32)))).toBe(true);
        expect(pk.y.equals(Buffer.from(expectedBuf.subarray(32, 64)))).toBe(true);
    });
});
//# sourceMappingURL=quotefpc.integration.test.js.map