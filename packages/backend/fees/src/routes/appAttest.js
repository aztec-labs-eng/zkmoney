import express from "express";
import { logger } from "@obsidion/sdk";
/**
 * Create App Attest routes for transaction approval.
 */
export function createAppAttestRouter(service) {
    const router = express.Router();
    /**
     * POST /fees/api/app-attest/approve
     * Transaction approval: check enrollment + rate limit, sign approval.
     */
    router.post("/approve", async (req, res) => {
        try {
            const request = req.body;
            if (!request.userIdHash) {
                return res.status(400).json({
                    error: "Missing required field: userIdHash",
                });
            }
            const result = await service.approveTransaction(request.userIdHash, request.tpkMHash, request.date);
            return res.json(result);
        }
        catch (error) {
            logger.error("Error during transaction approval:", error);
            const statusCode = error.message === "Daily transaction limit exceeded"
                ? 429
                : 500;
            return res.status(statusCode).json({
                error: error.message,
            });
        }
    });
    return router;
}
//# sourceMappingURL=appAttest.js.map