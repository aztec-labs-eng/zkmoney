import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { StaticPriceProvider, CoinGeckoPriceProvider } from "../../src/quoteService/priceProvider.js";
describe("StaticPriceProvider", () => {
    it("should return configured rate", async () => {
        const provider = new StaticPriceProvider(500n, 100n);
        const rate = await provider.getRate();
        expect(rate.rateNum).toBe(500n);
        expect(rate.rateDen).toBe(100n);
    });
});
describe("CoinGeckoPriceProvider", () => {
    const fallback = new StaticPriceProvider(1n, 1n);
    beforeEach(() => {
        vi.stubGlobal("fetch", vi.fn());
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });
    function mockFetchOk(price) {
        ;
        fetch.mockResolvedValue({
            ok: true,
            json: async () => ({ ethereum: { usd: price } }),
        });
    }
    function mockFetchError() {
        ;
        fetch.mockRejectedValue(new Error("network error"));
    }
    it("should compute correct rateNum/rateDen from API response", async () => {
        mockFetchOk(3456.78);
        const provider = new CoinGeckoPriceProvider("test-key", fallback);
        const rate = await provider.getRate();
        expect(rate.rateNum).toBe(3456780000n);
        expect(rate.rateDen).toBe(1000000n);
    });
    it("should fetch once and cache forever", async () => {
        mockFetchOk(2000.0);
        const provider = new CoinGeckoPriceProvider("test-key", fallback);
        const first = await provider.getRate();
        const second = await provider.getRate();
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(first).toEqual(second);
    });
    it("should fall back to static provider on API error", async () => {
        mockFetchError();
        const provider = new CoinGeckoPriceProvider("test-key", fallback);
        const rate = await provider.getRate();
        expect(rate.rateNum).toBe(1n);
        expect(rate.rateDen).toBe(1n);
    });
    it("should pass API key header", async () => {
        mockFetchOk(1000.0);
        const provider = new CoinGeckoPriceProvider("my-secret-key", fallback);
        await provider.getRate();
        expect(fetch).toHaveBeenCalledWith("https://api.coingecko.com/api/v3/simple/price?ids=ethereum&vs_currencies=usd", { headers: { "x-cg-demo-api-key": "my-secret-key" } });
    });
});
//# sourceMappingURL=priceProvider.test.js.map