declare class PaylinkStore {
    private static paylinks;
    private static network;
    private static dataDir;
    private static dataFile;
    private static initialized;
    private static saveToDisk;
    private static loadFromDisk;
    private static ensureInitialized;
    static storePaylink(hash: string, encryptedData: string): void;
    static getPaylink(hash: string): string | null;
    static hasPaylink(hash: string): boolean;
    static getCount(): number;
    static clearAll(): void;
}
export default PaylinkStore;
//# sourceMappingURL=paylinkStore.d.ts.map