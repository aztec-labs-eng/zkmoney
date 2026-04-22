export class StaticPriceProvider {
    rateNum;
    rateDen;
    constructor(rateNum, rateDen) {
        this.rateNum = rateNum;
        this.rateDen = rateDen;
    }
    async getRate() {
        return { rateNum: this.rateNum, rateDen: this.rateDen };
    }
}
const DECIMAL_SCALE = 1000000n;
export class CoinGeckoPriceProvider {
    apiKey;
    fallback;
    cachedRate = null;
    constructor(apiKey, fallback) {
        this.apiKey = apiKey;
        this.fallback = fallback;
    }
    async getRate() {
        if (this.cachedRate) {
            return this.cachedRate;
        }
        try {
            const res = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=ethereum&vs_currencies=usd", { headers: { "x-cg-demo-api-key": this.apiKey } });
            if (!res.ok) {
                throw new Error(`CoinGecko API returned ${res.status}`);
            }
            const data = (await res.json());
            const price = data.ethereum.usd;
            const rateNum = BigInt(Math.round(price * Number(DECIMAL_SCALE)));
            this.cachedRate = { rateNum, rateDen: DECIMAL_SCALE };
            return this.cachedRate;
        }
        catch {
            return this.fallback.getRate();
        }
    }
}
//# sourceMappingURL=priceProvider.js.map