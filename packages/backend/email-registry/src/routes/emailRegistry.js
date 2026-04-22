import express from "express";
import RegistryStore from "../registryStore.js";
import rateLimit from "express-rate-limit";
import { logger } from "../utils/logger.js";
import { getEmailHashSchema, storeMappingSchema } from "../utils/validationHelper.js";
const router = express.Router();
// Store mapping handler
const storeMappingHandler = async (req, res) => {
    const validationResult = storeMappingSchema.safeParse(req.body);
    if (!validationResult.success) {
        const errors = validationResult.error.issues.map((err) => ({
            field: err.path.join("."),
            message: err.message,
        }));
        logger.log("Validation failed for store-mapping:", { body: req.body, errors });
        res.status(400).json({ error: "Validation failed", details: errors });
        return;
    }
    const { emailHash, subHash, networkId } = validationResult.data;
    logger.log("Received mapping request:", { emailHash, subHash });
    const result = await RegistryStore.addSubHashMapping(emailHash, subHash, networkId);
    if (result.isErr()) {
        const error = result.error;
        logger.log("Failed to store mapping:", { emailHash, subHash, error: error.message });
        res.status(500).json({
            error: "Failed to store mapping",
            code: error.code,
            message: error.message,
        });
        return;
    }
    logger.log("Successfully stored mapping:", { emailHash, subHash });
    res.json({ success: true });
};
// Get subHash handler
const getSubHashHandler = async (req, res) => {
    const validationResult = getEmailHashSchema.safeParse(req.params);
    if (!validationResult.success) {
        const errors = validationResult.error.issues.map((err) => ({
            field: err.path.join("."),
            message: err.message,
        }));
        res.status(400).json({ error: "Validation failed", details: errors });
        return;
    }
    const { emailHash, networkId } = validationResult.data;
    logger.log("Received retrieval request for emailHash:", emailHash);
    const result = await RegistryStore.getSubHashMapping(emailHash, networkId);
    if (result.isErr()) {
        const error = result.error;
        logger.log("No mapping found for emailHash:", emailHash, error.message);
        res.status(404).json({
            error: "Mapping not found",
            code: error.code,
            message: error.message,
        });
        return;
    }
    if (!result.value) {
        res.status(404).json({
            error: "Mapping not found",
            code: "NOT_FOUND",
            message: "Mapping not found",
        });
        return;
    }
    const mapping = result.value;
    logger.log("Successfully retrieved mapping:", {
        emailHash: mapping.emailHash,
        subHash: mapping.subHash,
    });
    res.json({ subHash: mapping.subHash });
};
// Check if email hash exists handler
const checkEmailHashHandler = async (req, res) => {
    const validationResult = getEmailHashSchema.safeParse(req.params);
    if (!validationResult.success) {
        const errors = validationResult.error.issues.map((err) => ({
            field: err.path.join("."),
            message: err.message,
        }));
        res.status(400).json({ error: "Validation failed", details: errors });
        return;
    }
    const { emailHash, networkId } = validationResult.data;
    logger.log("Received check request for emailHash:", emailHash);
    const result = await RegistryStore.hasEmailHash(emailHash, networkId);
    if (result.isErr()) {
        const error = result.error;
        logger.log("Failed to check emailHash:", { emailHash: emailHash, error: error.message });
        res.status(500).json({
            error: "Failed to check emailHash",
            code: error.code,
            message: error.message,
        });
        return;
    }
    const exists = result.value;
    logger.log("EmailHash check result:", {
        emailHash: emailHash,
        exists,
    });
    res.json({ exists });
};
// Rate limit configuration
// Disable rate limiting in test environment to avoid test pollution
const subHashRateLimit = process.env.NODE_ENV === "test"
    ? (req, res, next) => next()
    : rateLimit({
        windowMs: 15 * 60 * 1000, // 15 minutes
        max: 100, // limit each IP to 100 requests per windowMs
    });
// Routes
router.post("/store-mapping", storeMappingHandler);
router.get("/get-sub-hash/:emailHash/:networkId", subHashRateLimit, getSubHashHandler);
router.get("/check-email-hash/:emailHash/:networkId", subHashRateLimit, checkEmailHashHandler);
export default router;
//# sourceMappingURL=emailRegistry.js.map