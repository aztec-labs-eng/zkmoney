import express from "express";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { logger } from "@obsidion/sdk";
/**
 * Create quote routes for FPCMultiAsset fee payment.
 */
export function createQuoteRouter(service) {
    const router = express.Router();
    /**
     * GET /fees/api/quote?user=<addr>&accepted_asset=<addr>&fj_amount=<u128>
     *
     * Returns a signed quote for the given parameters.
     */
    router.get("/", async (req, res) => {
        try {
            const { user, accepted_asset, fj_amount } = req.query;
            if (!user || !accepted_asset || !fj_amount) {
                return res.status(400).json({
                    error: "Missing required query parameters: user, accepted_asset, fj_amount",
                });
            }
            const userAddress = AztecAddress.fromString(user);
            const assetAddress = AztecAddress.fromString(accepted_asset);
            const fjAmount = BigInt(fj_amount);
            const quote = await service.getQuote(userAddress, assetAddress, fjAmount);
            return res.json(quote);
        }
        catch (error) {
            logger.error("Error generating quote:", error);
            return res.status(500).json({
                error: error.message,
            });
        }
    });
    return router;
}
//# sourceMappingURL=quote.js.map