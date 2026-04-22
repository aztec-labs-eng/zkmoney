import express from "express";
import RegistryStore from "../registryStore.js";
import { logger } from "../utils/logger.js";
import { networkISchema } from "../utils/validationHelper.js";
const router = express.Router();
// Get current stored JWK IDs
router.get("/get-jwk/:networkId", async (req, res) => {
    const validationResult = networkISchema.safeParse(req.params);
    if (!validationResult.success) {
        const errors = validationResult.error.issues.map((err) => ({
            field: err.path.join("."),
            message: err.message,
        }));
        logger.log("Validation failed for get-jwk:", { params: req.params, errors });
        res.status(400).json({ success: false, error: "Validation failed", details: errors });
        return;
    }
    const { networkId } = validationResult.data;
    logger.log("Getting JWK IDs for network:", networkId.slice(0, 8));
    const jwkIdsResult = await RegistryStore.getJwkIds(networkId);
    if (jwkIdsResult.isErr()) {
        const error = jwkIdsResult.error;
        logger.log("Failed to get JWK IDs:", error.message);
        res.status(500).json({
            success: false,
            error: error.message,
            code: error.code,
        });
        return;
    }
    const jwkIds = jwkIdsResult.value;
    logger.log("Successfully got JWK IDs:", jwkIds);
    // Convert BigInt to string for JSON serialization
    const serializedJwkIds = jwkIds.map((jwk) => ({
        id: jwk.id.toString(),
        lastUpdated: jwk.lastUpdated,
    }));
    res.json({ success: true, jwkIds: serializedJwkIds });
});
export default router;
//# sourceMappingURL=googlePubKey.js.map