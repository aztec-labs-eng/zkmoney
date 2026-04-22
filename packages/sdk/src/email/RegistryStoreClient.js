export class EmailRegistryStoreClient {
    backendUrl;
    networkId;
    constructor(backendUrl, networkId) {
        this.backendUrl = backendUrl + "/api";
        this.networkId = networkId;
    }
    async sendSubHashToBackend(emailHash, subHash) {
        try {
            // Convert to hex strings if they are BigInts
            const emailHashHex = typeof emailHash === "bigint"
                ? "0x" + emailHash.toString(16).padStart(64, "0")
                : emailHash;
            const subHashHex = typeof subHash === "bigint" ? "0x" + subHash.toString(16).padStart(64, "0") : subHash;
            const response = await fetch(`${this.backendUrl}/email-registry/store-mapping`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({
                    emailHash: emailHashHex,
                    subHash: subHashHex,
                    networkId: this.networkId,
                }),
            });
            if (!response.ok) {
                throw new Error("Failed to store mapping in backend");
            }
        }
        catch (error) {
            console.error("Failed to store mapping in backend:", error);
            throw error;
        }
    }
    async getSubHashFromBackend(emailHash) {
        try {
            // Convert emailHash to 0x-prefixed hex string, padded to 64 chars
            const emailHashHex = typeof emailHash === "bigint"
                ? "0x" + emailHash.toString(16).padStart(64, "0")
                : emailHash.toString().toLowerCase().startsWith("0x")
                    ? emailHash.toString().toLowerCase()
                    : "0x" + emailHash.toString().toLowerCase();
            console.log("Looking up subHash for emailHash:", emailHashHex);
            const response = await fetch(`${this.backendUrl}/email-registry/get-sub-hash/${emailHashHex}/${this.networkId}`, {
                method: "GET",
                headers: {
                    Accept: "application/json",
                },
            });
            if (!response.ok) {
                throw new Error("Failed to retrieve subHash");
            }
            const data = await response.json();
            return data.subHash;
        }
        catch (error) {
            console.error("Failed to retrieve subHash:", error);
            throw error;
        }
    }
    async checkEmailHashExists(emailHash) {
        try {
            // Convert emailHash to 0x-prefixed hex string, padded to 64 chars
            const emailHashHex = typeof emailHash === "bigint"
                ? "0x" + emailHash.toString(16).padStart(64, "0")
                : emailHash.toString().toLowerCase().startsWith("0x")
                    ? emailHash.toString().toLowerCase()
                    : "0x" + emailHash.toString().toLowerCase();
            console.log("Checking if emailHash exists:", emailHashHex);
            const response = await fetch(`${this.backendUrl}/email-registry/check-email-hash/${emailHashHex}/${this.networkId}`, {
                method: "GET",
                headers: {
                    Accept: "application/json",
                },
            });
            if (!response.ok) {
                throw new Error("Failed to check emailHash existence");
            }
            const data = await response.json();
            return data.exists;
        }
        catch (error) {
            console.error("Failed to check emailHash existence:", error);
            throw error;
        }
    }
}
//# sourceMappingURL=RegistryStoreClient.js.map