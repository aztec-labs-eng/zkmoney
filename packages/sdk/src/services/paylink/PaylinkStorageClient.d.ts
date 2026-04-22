/**
 * Client for interacting with the Paylink Storage Service backend
 * Handles HTTP communication for storing and retrieving encrypted paylink data
 */
export declare class PaylinkStorageClient {
    private baseUrl;
    constructor(baseUrl?: string);
    /**
     * Store encrypted paylink data on the backend
     * @param hash - The hash key for storing the data
     * @param encryptedData - Base64 encoded encrypted data
     * @throws Error if the storage request fails
     */
    storePaylink(hash: string, encryptedData: string): Promise<void>;
    /**
     * Fetch encrypted paylink data from the backend
     * @param hash - The hash key to retrieve
     * @returns Base64 encoded encrypted data
     * @throws Error if the fetch request fails
     */
    fetchPaylink(hash: string): Promise<string>;
    /**
     * Set a custom base URL for the storage service
     * Useful for testing or switching between environments
     * @param url - The base URL
     */
    setBaseUrl(url: string): void;
    /**
     * Get the current base URL
     * @returns The base URL
     */
    getBaseUrl(): string;
}
//# sourceMappingURL=PaylinkStorageClient.d.ts.map