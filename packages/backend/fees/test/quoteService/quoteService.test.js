import { describe, it, expect, beforeAll } from "vitest";
import { QuoteService } from "../../src/quoteService/quoteService.js";
import { QuoteSigner } from "../../src/quoteService/quoteSigner.js";
import { CoinGeckoPriceProvider, StaticPriceProvider, } from "../../src/quoteService/priceProvider.js";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import dotenv from "dotenv";
dotenv.config();
// Test private key (32 bytes)
const TEST_PRIVATE_KEY_BYTES = Buffer.from([
    0x0b, 0x9b, 0x3a, 0xde, 0xe6, 0xb3, 0xd8, 0x1b, 0x28, 0xa0, 0x88, 0x6b, 0x2a, 0x84, 0x15, 0xc7,
    0xda, 0x31, 0x29, 0x1a, 0x5e, 0x96, 0xbb, 0x7a, 0x56, 0x63, 0x9e, 0x17, 0x7d, 0x30, 0x1b, 0xeb,
]);
const TEST_API_KEY = process.env.COIN_GECKO_API_KEY || "";
describe("QuoteService", () => {
    let signer;
    const fpcAddress = AztecAddress.fromBigInt(100n);
    const usdcAddress = AztecAddress.fromBigInt(200n);
    const userAddress = AztecAddress.fromBigInt(300n);
    beforeAll(() => {
        signer = new QuoteSigner(TEST_PRIVATE_KEY_BYTES);
    });
    it("should compute 1:1 exchange rate with zero fee bips", async () => {
        const service = new QuoteService(signer, fpcAddress, new StaticPriceProvider(1n, 1n), 0, 300);
        const quote = await service.getQuote(userAddress, usdcAddress, 1000n);
        expect(BigInt(quote.aaPaymentAmount)).toBe(1000n);
        expect(BigInt(quote.fjAmount)).toBe(1000n);
    });
    it("should apply fee bips correctly", async () => {
        // 100 bips = 1%
        const service = new QuoteService(signer, fpcAddress, new StaticPriceProvider(1n, 1n), 100, 300);
        const quote = await service.getQuote(userAddress, usdcAddress, 10000n);
        // 10000 * 1 * 10100 / (1 * 10000) = 10100
        expect(BigInt(quote.aaPaymentAmount)).toBe(10100n);
    });
    it("should apply exchange rate correctly", async () => {
        // 2:1 exchange rate (2 tokens per 1 fee juice)
        const service = new QuoteService(signer, fpcAddress, new StaticPriceProvider(2n, 1n), 0, 300);
        const quote = await service.getQuote(userAddress, usdcAddress, 1000n);
        expect(BigInt(quote.aaPaymentAmount)).toBe(2000n);
    });
    it("should ceil division for fractional amounts", async () => {
        // Rate 1:3, so 10 fee juice = ceil(10/3) = 4 tokens
        const service = new QuoteService(signer, fpcAddress, new StaticPriceProvider(1n, 3n), 0, 300);
        const quote = await service.getQuote(userAddress, usdcAddress, 10n);
        // ceil(10 * 1 * 10000 / (3 * 10000)) = ceil(10/3) = 4
        expect(BigInt(quote.aaPaymentAmount)).toBe(4n);
    });
    it("should set validUntil in the future", async () => {
        const service = new QuoteService(signer, fpcAddress, new StaticPriceProvider(1n, 1n), 0, 300);
        const now = Math.floor(Date.now() / 1000);
        const quote = await service.getQuote(userAddress, usdcAddress, 1000n);
        // validUntil should be approximately now + 300
        expect(quote.validUntil).toBeGreaterThanOrEqual(now + 299);
        expect(quote.validUntil).toBeLessThanOrEqual(now + 301);
    });
    it("should return hex-encoded 128-char signature", async () => {
        const service = new QuoteService(signer, fpcAddress, new StaticPriceProvider(1n, 1n), 0, 300);
        const quote = await service.getQuote(userAddress, usdcAddress, 1000n);
        // 64 bytes = 128 hex chars
        expect(quote.signature.length).toBe(128);
        expect(/^[0-9a-f]+$/.test(quote.signature)).toBe(true);
    });
    it("should return correct accepted asset", async () => {
        const service = new QuoteService(signer, fpcAddress, new StaticPriceProvider(1n, 1n), 0, 300);
        const quote = await service.getQuote(userAddress, usdcAddress, 1000n);
        expect(quote.acceptedAsset).toBe(usdcAddress.toString());
    });
    it("should use custom validity seconds", async () => {
        const service = new QuoteService(signer, fpcAddress, new StaticPriceProvider(1n, 1n), 0, 600);
        const now = Math.floor(Date.now() / 1000);
        const quote = await service.getQuote(userAddress, usdcAddress, 1000n);
        expect(quote.validUntil).toBeGreaterThanOrEqual(now + 599);
        expect(quote.validUntil).toBeLessThanOrEqual(now + 601);
    });
    describe("CoinGeckoPriceProvider", () => {
        it("should compute correct rateNum/rateDen from API response", async () => {
            const provider = new CoinGeckoPriceProvider(TEST_API_KEY, new StaticPriceProvider(1n, 1n));
            const quoteService = new QuoteService(signer, fpcAddress, provider, 0, 300);
            const quote = await quoteService.getQuote(userAddress, usdcAddress, 91800000000000n);
            console.log("quote:", quote);
            expect(quote).toBeDefined();
            expect(quote.signature).not.toBe(undefined);
            expect(quote.acceptedAsset).toBe(usdcAddress.toString());
        });
    });
});
//# sourceMappingURL=quoteService.test.js.map