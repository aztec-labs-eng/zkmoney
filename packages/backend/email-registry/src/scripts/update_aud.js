// Add an audience (AUD) to the Email Registry contract
import dotenv from "dotenv";
dotenv.config();
import { EmailRegistryServer } from "../services/EmailRegistryServer.js";
import { placeholder } from "./placeholder.js";
async function main() {
    const aud = process.argv[2] || process.env.AUD;
    const networkId = process.env.NETWORK_ID || "1";
    if (!aud || !networkId) {
        console.error("Aud and networkId are required");
        process.exit(1);
    }
    const { wallet, adminAccount } = await placeholder();
    const emailRegistry = new EmailRegistryServer(wallet, adminAccount, networkId);
    try {
        await emailRegistry.addAudToContract(aud);
    }
    catch (error) {
        console.error("Error adding aud to contract:", error);
        process.exit(1);
    }
    console.log("Aud added to contract");
    process.exit(0);
}
main().catch((error) => {
    console.error("Error:", error);
    process.exit(1);
});
//# sourceMappingURL=update_aud.js.map