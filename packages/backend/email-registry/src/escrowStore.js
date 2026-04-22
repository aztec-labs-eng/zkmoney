import { eq, and } from "drizzle-orm";
import { ok, err } from "neverthrow";
import { z } from "zod";
import { db } from "./db/index.js";
import { escrowRecords } from "./db/schema.js";
import { logger } from "./utils/logger";
import { aztecAddressSchema, txHashSchema, hexString } from "./utils/validationHelper";
// Validation schemas
const addEscrowRecordSchema = z.object({
    contractAddress: aztecAddressSchema,
    txHash: txHashSchema,
    networkId: hexString,
});
const getEscrowRecordSchema = z.object({
    contractAddress: aztecAddressSchema,
    networkId: hexString,
});
class EscrowStore2 {
    static async addEscrowRecord(contractAddress, txHash, networkId) {
        // Validate inputs
        const validationResult = addEscrowRecordSchema.safeParse({
            contractAddress,
            txHash,
            networkId,
        });
        if (!validationResult.success) {
            return err({
                code: "VALIDATION_ERROR",
                message: validationResult.error.issues[0].message,
            });
        }
        const { contractAddress: validatedContractAddress, txHash: validatedTxHash, networkId: validatedNetworkId, } = validationResult.data;
        logger.log(`Adding escrow record for network ${validatedNetworkId.slice(0, 8)}:`, {
            contractAddress: validatedContractAddress,
            txHash: validatedTxHash,
        });
        try {
            // Check if record already exists
            const existing = await db
                .select({ id: escrowRecords.id })
                .from(escrowRecords)
                .where(and(eq(escrowRecords.networkId, validatedNetworkId), eq(escrowRecords.contractAddress, validatedContractAddress)))
                .limit(1);
            if (existing.length > 0) {
                return err({
                    code: "ALREADY_EXISTS",
                    message: "Escrow record already exists for this contract address and network",
                });
            }
            // Insert new record
            await db.insert(escrowRecords).values({
                networkId: validatedNetworkId,
                contractAddress: validatedContractAddress,
                txHash: validatedTxHash,
            });
            logger.log("Escrow record saved to database");
            return ok(undefined);
        }
        catch (error) {
            logger.log("Failed to add escrow record:", error);
            return err({
                code: "DATABASE_ERROR",
                message: "Failed to add escrow record",
                cause: error,
            });
        }
    }
    static async hasContractAddress(contractAddress, networkId) {
        // Validate inputs
        const validationResult = getEscrowRecordSchema.safeParse({
            contractAddress,
            networkId,
        });
        if (!validationResult.success) {
            return err({
                code: "VALIDATION_ERROR",
                message: validationResult.error.issues[0].message,
            });
        }
        const { contractAddress: validatedContractAddress, networkId: validatedNetworkId, } = validationResult.data;
        try {
            const result = await db
                .select({ id: escrowRecords.id })
                .from(escrowRecords)
                .where(and(eq(escrowRecords.networkId, validatedNetworkId), eq(escrowRecords.contractAddress, validatedContractAddress)))
                .limit(1);
            return ok(result.length > 0);
        }
        catch (error) {
            logger.log("Failed to check contract address:", error);
            return err({
                code: "DATABASE_ERROR",
                message: "Failed to check contract address",
                cause: error,
            });
        }
    }
    static async getEscrowRecord(contractAddress, networkId) {
        // Validate inputs
        const validationResult = getEscrowRecordSchema.safeParse({
            contractAddress,
            networkId,
        });
        if (!validationResult.success) {
            return err({
                code: "VALIDATION_ERROR",
                message: validationResult.error.issues[0].message,
            });
        }
        const { contractAddress: validatedContractAddress, networkId: validatedNetworkId, } = validationResult.data;
        try {
            const result = await db
                .select()
                .from(escrowRecords)
                .where(and(eq(escrowRecords.networkId, validatedNetworkId), eq(escrowRecords.contractAddress, validatedContractAddress)))
                .limit(1);
            if (result.length === 0) {
                return ok(undefined);
            }
            const record = result[0];
            return ok({
                contractAddress: record.contractAddress,
                txHash: record.txHash,
                timestamp: record.createdAt.getTime(),
            });
        }
        catch (error) {
            logger.log("Failed to get escrow record:", error);
            return err({
                code: "DATABASE_ERROR",
                message: "Failed to get escrow record",
                cause: error,
            });
        }
    }
}
export default EscrowStore2;
//# sourceMappingURL=escrowStore.js.map