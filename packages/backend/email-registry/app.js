import express from "express";
import cors from "cors";
import cron from "node-cron";
import googlePubKeyRouter from "./src/routes/googlePubKey.js";
import emailRegistryRouter from "./src/routes/emailRegistry.js";
import priceRouter from "./src/routes/priceRouter.js";
import mailgunRouter from "./src/routes/mailgun.js";
import { fetchPrices } from "./src/services/priceService.js";
import { AZTEC_NODE_URL, Network, NETWORK } from "./src/utils/constants.js";
import { logger } from "./src/utils/logger.js";
import dotenv from "dotenv";
dotenv.config();
dotenv.config({ path: "../.env" }); // Load parent backend .env too
const app = express();
const PORT = process.env.PORT || 5010;
app.use(cors({
    credentials: true,
    origin: true,
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    preflightContinue: false,
    optionsSuccessStatus: 204,
}));
// Set additional headers for Private Network requests
app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Private-Network", "true");
    next();
});
app.use(express.json());
app.use("/email/api/google", googlePubKeyRouter);
app.use("/email/api/email-registry", emailRegistryRouter);
app.use("/email/api/prices", priceRouter);
app.use("/email/api/mailgun", mailgunRouter);
// Schedule cron job to update prices every 10 minutes
cron.schedule("*/10 * * * *", async () => {
    logger.log("Running scheduled price update");
    await fetchPrices();
});
// Initial price fetch on startup
fetchPrices().catch((err) => {
    logger.error("Error during initial price fetch:", err);
});
// ─── JWK Sync Cron (testnet/mainnet only) ───────────────────────────────────
// Google rotates JWK keys roughly every 6 hours.
// We sync every 4 hours to stay ahead.
async function startJwkSyncCron() {
    if (NETWORK === Network.SANDBOX) {
        logger.log("Skipping JWK sync cron in sandbox mode");
        return;
    }
    try {
        const { createAztecNodeClient } = await import("@aztec/aztec.js/node");
        const { ObsidionWalletBackend } = await import("@obsidion/sdk/backend");
        const { EmailRegistryServer } = await import("./src/services/EmailRegistryServer.js");
        const { JWKSyncService } = await import("./src/services/JWKSyncService.js");
        const { ContractService, NodeContractServiceStorage } = await import("@obsidion/sdk");
        const { Fr } = await import("@aztec/aztec.js/fields");
        const { BlockNumber } = await import("@aztec/foundation/branded-types");
        const node = createAztecNodeClient(AZTEC_NODE_URL);
        const proverEnabled = NETWORK !== Network.SANDBOX;
        const wallet = await ObsidionWalletBackend.create(node, { proverEnabled });
        const adminSecretKey = process.env.ADMIN_SECRET_KEY;
        if (!adminSecretKey) {
            logger.error("ADMIN_SECRET_KEY not set — JWK sync cron disabled");
            return;
        }
        const adminAccount = await wallet.getAdminAccount(Fr.fromString(adminSecretKey), Fr.ONE);
        const blockHash = await (await wallet.node.getBlock(BlockNumber(1)))?.hash();
        const networkId = blockHash ? BigInt(blockHash.toString()).toString() : "";
        const storage = new NodeContractServiceStorage("0.9.0", NETWORK);
        const contractService = ContractService.getInstance(storage, wallet.node, wallet.pxe, NETWORK, {
            useHardcodedArtifact: true,
            useLocalArtifactForToken: true,
        });
        // Register our SponsorFPC so the wallet can pay fees for JWK sync txs
        await contractService.fetchAddressesForRegistry();
        const sponsorFpcAddr = await contractService.getContractAddress("sponsorFPC");
        if (sponsorFpcAddr) {
            wallet.setOwnSponsorFPCAddress(sponsorFpcAddr);
            logger.log(`  SponsorFPC: ${sponsorFpcAddr.toString()}`);
        }
        else {
            logger.error("sponsorFPC address not found — JWK sync will fail");
        }
        const emailRegistryServer = new EmailRegistryServer(wallet, adminAccount, networkId, contractService);
        const jwkSyncService = new JWKSyncService(emailRegistryServer);
        // Initial sync
        logger.log("Running initial JWK sync...");
        try {
            const result = await jwkSyncService.syncJwkKeys();
            logger.log("Initial JWK sync complete:", {
                added: result.added.length,
                removed: result.removed.length,
            });
        }
        catch (err) {
            logger.error("Initial JWK sync failed:", err);
        }
        // Schedule every hour
        cron.schedule("0 * * * *", async () => {
            logger.log("Running scheduled JWK sync...");
            try {
                const result = await jwkSyncService.syncJwkKeys();
                logger.log("Scheduled JWK sync complete:", {
                    added: result.added.length,
                    removed: result.removed.length,
                });
            }
            catch (err) {
                logger.error("Scheduled JWK sync failed:", err);
            }
        });
        logger.log("JWK sync cron scheduled (every hour)");
    }
    catch (err) {
        logger.error("Failed to initialize JWK sync cron:", err);
    }
}
app.listen(PORT, () => {
    logger.log(`Server is running on port ${PORT}`);
    logger.log(`Network: ${NETWORK}`);
    logger.log(`AZTEC_NODE_URL: ${AZTEC_NODE_URL}`);
    // Start JWK sync after server is listening
    startJwkSyncCron();
});
export default app;
//# sourceMappingURL=app.js.map