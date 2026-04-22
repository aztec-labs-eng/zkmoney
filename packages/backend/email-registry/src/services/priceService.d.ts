interface TokenPrice {
    usd: number;
    usd_24h_change?: number;
}
interface PriceData {
    [symbol: string]: TokenPrice;
}
interface StoredPriceData {
    lastUpdated: number;
    prices: PriceData;
}
export declare const fetchPrices: () => Promise<PriceData | null>;
export declare const getPriceData: () => StoredPriceData;
export {};
//# sourceMappingURL=priceService.d.ts.map