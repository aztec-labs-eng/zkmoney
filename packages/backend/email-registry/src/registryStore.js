import { eq, and } from "drizzle-orm";
import { ok, err } from "neverthrow";
import { db } from "./db/index.js";
import { jwkIds, subHashMappings } from "./db/schema.js";
import { logger } from "./utils/logger";
import { jwkIdSchema, subHashMappingSchema, getSubHashMappingSchema, bigIntStringSchema, } from "./utils/validationHelper";
class RegistryStore {
    static async addJwkId(jwkId, networkId) {
        // Validate inputs
        const validationResult = jwkIdSchema.safeParse({
            jwkId,
            networkId,
        });
        if (!validationResult.success) {
            return err({
                code: "VALIDATION_ERROR",
                message: validationResult.error.issues[0].message,
            });
        }
        const { jwkId: validatedJwkId, networkId: validatedNetworkId } = validationResult.data;
        // Convert bigint to hex string (0x + 64 hex chars = 66 chars total)
        const networkIdString = networkId.toString();
        const jwkIdString = "0x" + validatedJwkId.toString(16).padStart(64, "0");
        logger.log(`Adding JWK ID for network ${validatedNetworkId.slice(0, 8)}:`, validatedJwkId);
        try {
            // Use upsert to handle existing JWK IDs
            await db
                .insert(jwkIds)
                .values({
                networkId: networkIdString,
                jwkId: jwkIdString,
            })
                .onConflictDoUpdate({
                target: [jwkIds.networkId, jwkIds.jwkId],
                set: {
                    lastUpdated: new Date(),
                },
            });
            logger.log("JWK ID saved to database");
            return ok(undefined);
        }
        catch (error) {
            logger.log("Failed to add JWK ID:", error);
            return err({
                code: "DATABASE_ERROR",
                message: "Failed to add JWK ID",
                cause: error,
            });
        }
    }
    static async removeJwkId(jwkId, networkId) {
        // Validate inputs
        const validationResult = jwkIdSchema.safeParse({
            jwkId,
            networkId,
        });
        if (!validationResult.success) {
            return err({
                code: "VALIDATION_ERROR",
                message: validationResult.error.issues[0].message,
            });
        }
        const { jwkId: validatedJwkId, networkId: validatedNetworkId } = validationResult.data;
        // Convert bigint to hex string (0x + 64 hex chars = 66 chars total)
        const jwkIdString = "0x" + validatedJwkId.toString(16).padStart(64, "0");
        logger.log(`Removing JWK ID for network ${validatedNetworkId.slice(0, 8)}:`, validatedJwkId);
        try {
            // Check if the JWK ID exists before attempting to delete
            const existing = await db
                .select({ id: jwkIds.id })
                .from(jwkIds)
                .where(and(eq(jwkIds.networkId, validatedNetworkId), eq(jwkIds.jwkId, jwkIdString)))
                .limit(1);
            if (existing.length === 0) {
                // Not an error - JWK ID doesn't exist, nothing to remove
                logger.log("JWK ID not found, nothing to remove");
                return ok(undefined);
            }
            await db
                .delete(jwkIds)
                .where(and(eq(jwkIds.networkId, validatedNetworkId), eq(jwkIds.jwkId, jwkIdString)));
            logger.log("JWK ID removed from database");
            return ok(undefined);
        }
        catch (error) {
            logger.log("Failed to remove JWK ID:", error);
            return err({
                code: "DATABASE_ERROR",
                message: "Failed to remove JWK ID",
                cause: error,
            });
        }
    }
    static async getJwkIds(networkId) {
        // Validate networkId
        const validationResult = bigIntStringSchema.safeParse(networkId);
        if (!validationResult.success) {
            return err({
                code: "VALIDATION_ERROR",
                message: validationResult.error.issues[0].message,
            });
        }
        const validatedNetworkId = validationResult.data;
        try {
            const results = await db.select().from(jwkIds).where(eq(jwkIds.networkId, validatedNetworkId));
            return ok(results.map((row) => ({
                id: BigInt(row.jwkId),
                lastUpdated: row.lastUpdated.getTime(),
            })));
        }
        catch (error) {
            logger.log("Failed to get JWK IDs:", error);
            return err({
                code: "DATABASE_ERROR",
                message: "Failed to get JWK IDs",
                cause: error,
            });
        }
    }
    static async addSubHashMapping(emailHash, subHash, networkId) {
        // Validate inputs
        const validationResult = subHashMappingSchema.safeParse({
            emailHash,
            subHash,
            networkId,
        });
        if (!validationResult.success) {
            return err({
                code: "VALIDATION_ERROR",
                message: validationResult.error.issues[0].message,
            });
        }
        const { emailHash: validatedEmailHash, subHash: validatedSubHash, networkId: validatedNetworkId, } = validationResult.data;
        logger.log(`Adding subHash mapping to store for network ${validatedNetworkId.slice(0, 8)}:`, {
            emailHash: validatedEmailHash,
            subHash: validatedSubHash,
        });
        try {
            // Use upsert to handle existing mappings
            await db
                .insert(subHashMappings)
                .values({
                networkId: validatedNetworkId,
                emailHash: validatedEmailHash,
                subHash: validatedSubHash,
            })
                .onConflictDoUpdate({
                target: [subHashMappings.networkId, subHashMappings.emailHash],
                set: {
                    subHash: validatedSubHash,
                    createdAt: new Date(),
                },
            });
            logger.log("SubHash mapping saved to database");
            return ok(undefined);
        }
        catch (error) {
            logger.log("Failed to add subHash mapping:", error);
            return err({
                code: "DATABASE_ERROR",
                message: "Failed to add subHash mapping",
                cause: error,
            });
        }
    }
    static async getSubHashMapping(emailHash, networkId) {
        // Validate inputs
        const validationResult = getSubHashMappingSchema.safeParse({
            emailHash,
            networkId,
        });
        if (!validationResult.success) {
            return err({
                code: "VALIDATION_ERROR",
                message: validationResult.error.issues[0].message,
            });
        }
        const { emailHash: validatedEmailHash, networkId: validatedNetworkId } = validationResult.data;
        logger.log(`Looking up subHash mapping for emailHash on network ${validatedNetworkId.slice(0, 8)}:`, validatedEmailHash);
        try {
            const results = await db
                .select()
                .from(subHashMappings)
                .where(and(eq(subHashMappings.networkId, validatedNetworkId), eq(subHashMappings.emailHash, validatedEmailHash)))
                .limit(1);
            if (results.length === 0) {
                logger.log(`No mapping found for emailHash on network ${validatedNetworkId.slice(0, 8)}:`, validatedEmailHash);
                return ok(undefined);
            }
            const mapping = results[0];
            logger.log("Found mapping:", mapping);
            return ok({
                emailHash: mapping.emailHash,
                subHash: mapping.subHash,
                timestamp: mapping.createdAt.getTime(),
            });
        }
        catch (error) {
            logger.log("Failed to get subHash mapping:", error);
            return err({
                code: "DATABASE_ERROR",
                message: "Failed to get subHash mapping",
                cause: error,
            });
        }
    }
    static async hasEmailHash(emailHash, networkId) {
        // Validate inputs after normalization
        const validationResult = getSubHashMappingSchema.safeParse({
            emailHash,
            networkId,
        });
        if (!validationResult.success) {
            return err({
                code: "VALIDATION_ERROR",
                message: validationResult.error.issues[0].message,
            });
        }
        const { emailHash: validatedEmailHash, networkId: validatedNetworkId } = validationResult.data;
        logger.log(`Checking if emailHash exists on network ${validatedNetworkId.slice(0, 8)}:`, validatedEmailHash);
        try {
            const results = await db
                .select({ id: subHashMappings.id })
                .from(subHashMappings)
                .where(and(eq(subHashMappings.networkId, validatedNetworkId), eq(subHashMappings.emailHash, validatedEmailHash)))
                .limit(1);
            const exists = results.length > 0;
            logger.log(`EmailHash ${validatedEmailHash} ${exists ? "exists" : "does not exist"} on network ${validatedNetworkId.slice(0, 8)}`);
            return ok(exists);
        }
        catch (error) {
            logger.log("Failed to check emailHash:", error);
            return err({
                code: "DATABASE_ERROR",
                message: "Failed to check emailHash",
                cause: error,
            });
        }
    }
}
export default RegistryStore;
//# sourceMappingURL=registryStore.js.map