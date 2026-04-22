export declare class EmailRegistryStoreClient {
    private backendUrl;
    private networkId;
    constructor(backendUrl: string, networkId: string);
    sendSubHashToBackend(emailHash: string | bigint, subHash: string | bigint): Promise<void>;
    getSubHashFromBackend(emailHash: bigint | string): Promise<string>;
    checkEmailHashExists(emailHash: bigint | string): Promise<boolean>;
}
//# sourceMappingURL=RegistryStoreClient.d.ts.map