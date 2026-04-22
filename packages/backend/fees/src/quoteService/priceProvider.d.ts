export interface ExchangeRate {
    rateNum: bigint;
    rateDen: bigint;
}
export interface PriceProvider {
    getRate(): Promise<ExchangeRate>;
}
export declare class StaticPriceProvider implements PriceProvider {
    private rateNum;
    private rateDen;
    constructor(rateNum: bigint, rateDen: bigint);
    getRate(): Promise<ExchangeRate>;
}
export declare class CoinGeckoPriceProvider implements PriceProvider {
    private apiKey;
    private fallback;
    private cachedRate;
    constructor(apiKey: string, fallback: StaticPriceProvider);
    getRate(): Promise<ExchangeRate>;
}
//# sourceMappingURL=priceProvider.d.ts.map