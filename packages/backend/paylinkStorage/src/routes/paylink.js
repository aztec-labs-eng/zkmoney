import express from "express";
import PaylinkStore from "../paylinkStore.js";
import rateLimit from "express-rate-limit";
import { validateRequest } from "../middleware/validation.js";
import { storePaylinkSchema, getPaylinkParamsSchema, } from "../validation/schemas.js";
const router = express.Router();
// Store encrypted paylink data handler
const storePaylinkHandler = async (req, res, next) => {
    const { hash, encryptedData } = req.body;
    try {
        // Store the paylink
        PaylinkStore.storePaylink(hash, encryptedData);
        res.json({
            success: true,
            hash,
            message: "Paylink stored successfully",
        });
    }
    catch (error) {
        res.status(500).json({
            error: "Failed to store paylink",
            message: error instanceof Error ? error.message : "Unknown error occurred",
        });
    }
};
// Get encrypted paylink data handler
const getPaylinkHandler = async (req, res, next) => {
    const { hash } = req.params;
    try {
        const encryptedData = PaylinkStore.getPaylink(hash);
        if (!encryptedData) {
            res.status(404).json({
                error: "Paylink not found",
                message: "No paylink exists with the provided hash",
            });
            return;
        }
        res.json({
            success: true,
            encryptedData,
        });
    }
    catch (error) {
        res.status(500).json({
            error: "Failed to retrieve paylink",
            message: error instanceof Error ? error.message : "Unknown error occurred",
        });
    }
};
// Rate limit configuration
const paylinkRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 100, // limit each IP to 100 requests per windowMs
    message: {
        error: "Too many requests",
        message: "Rate limit exceeded. Please try again later.",
    },
});
// Routes with validation middleware
router.post("/store", paylinkRateLimit, validateRequest(storePaylinkSchema, "body"), storePaylinkHandler);
router.get("/:hash", paylinkRateLimit, validateRequest(getPaylinkParamsSchema, "params"), getPaylinkHandler);
export default router;
//# sourceMappingURL=paylink.js.map