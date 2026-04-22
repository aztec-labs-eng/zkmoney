// Update JWK IDs from Google public keys - adds new keys and removes outdated ones
import dotenv from "dotenv";
dotenv.config();
import { EmailRegistryServer } from "../services/EmailRegistryServer.js";
import { JWKSyncService } from "../services/JWKSyncService.js";
import { placeholder } from "./placeholder.js";
async function main() {
    const networkId = process.env.NETWORK_ID || "1";
    if (!networkId) {
        console.error("NetworkId is required");
        console.error("Set NETWORK_ID environment variable");
        process.exit(1);
    }
    const { wallet, adminAccount } = await placeholder();
    const emailRegistry = new EmailRegistryServer(wallet, adminAccount, networkId);
    const jwkSyncService = new JWKSyncService(emailRegistry);
    try {
        console.log("Updating JWK IDs from Google public keys...");
        await jwkSyncService.syncJwkKeys();
        console.log("JWK IDs updated successfully");
    }
    catch (error) {
        console.error("Error updating JWK IDs:", error);
        process.exit(1);
    }
    process.exit(0);
}
main().catch((error) => {
    console.error("Error:", error);
    process.exit(1);
});
//# sourceMappingURL=update_jwk.js.map