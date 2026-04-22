/**
 * Client for interacting with the Paylink Storage Service backend
 * Handles HTTP communication for storing and retrieving encrypted paylink data
 */
export class PaylinkStorageClient {
    baseUrl;
    constructor(baseUrl) {
        this.baseUrl = baseUrl || process.env.PAYLINK_STORAGE_URL || "http://localhost:5020";
    }
    /**
     * Store encrypted paylink data on the backend
     * @param hash - The hash key for storing the data
     * @param encryptedData - Base64 encoded encrypted data
     * @throws Error if the storage request fails
     */
    async storePaylink(hash, encryptedData) {
        const response = await fetch(`${this.baseUrl}/paylink/store`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                hash,
                encryptedData,
            }),
        });
        if (!response.ok) {
            const body = await response.text().catch(() => "");
            throw new Error(`Failed to store paylink: ${response.status} ${response.statusText} ${body}`);
        }
    }
    /**
     * Fetch encrypted paylink data from the backend
     * @param hash - The hash key to retrieve
     * @returns Base64 encoded encrypted data
     * @throws Error if the fetch request fails
     */
    async fetchPaylink(hash) {
        const response = await fetch(`${this.baseUrl}/paylink/${hash}`);
        if (!response.ok) {
            throw new Error(`Failed to fetch paylink: ${response.statusText}`);
        }
        const { encryptedData } = await response.json();
        return encryptedData;
    }
    /**
     * Set a custom base URL for the storage service
     * Useful for testing or switching between environments
     * @param url - The base URL
     */
    setBaseUrl(url) {
        this.baseUrl = url;
    }
    /**
     * Get the current base URL
     * @returns The base URL
     */
    getBaseUrl() {
        return this.baseUrl;
    }
}
//# sourceMappingURL=PaylinkStorageClient.js.map