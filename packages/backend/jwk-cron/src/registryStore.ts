import { eq, and } from "drizzle-orm"
import { Result, ok, err } from "neverthrow"
import { db } from "./db/index.js"
import { jwkIds } from "./db/schema.js"
import { logger } from "./utils/logger"
import { jwkIdSchema, bigIntStringSchema } from "./utils/validationHelper"

type JwkId = {
  id: bigint
  lastUpdated: number
}

// Error types for registry operations
export type RegistryStoreError = {
  code: "DATABASE_ERROR" | "NOT_FOUND" | "VALIDATION_ERROR"
  message: string
  cause?: unknown
}

class RegistryStore {
  static async addJwkId(
    jwkId: bigint,
    networkId: string,
  ): Promise<Result<void, RegistryStoreError>> {
    // Validate inputs
    const validationResult = jwkIdSchema.safeParse({
      jwkId,
      networkId,
    })

    if (!validationResult.success) {
      return err({
        code: "VALIDATION_ERROR",
        message: validationResult.error.issues[0].message,
      })
    }

    const { jwkId: validatedJwkId, networkId: validatedNetworkId } = validationResult.data

    // Convert bigint to hex string (0x + 64 hex chars = 66 chars total)
    const networkIdString = networkId.toString()
    const jwkIdString = "0x" + validatedJwkId.toString(16).padStart(64, "0")

    logger.log(`Adding JWK ID for network ${validatedNetworkId.slice(0, 8)}:`, validatedJwkId)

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
        })

      logger.log("JWK ID saved to database")
      return ok(undefined)
    } catch (error) {
      logger.log("Failed to add JWK ID:", error)
      return err({
        code: "DATABASE_ERROR",
        message: "Failed to add JWK ID",
        cause: error,
      })
    }
  }

  static async removeJwkId(
    jwkId: bigint,
    networkId: string,
  ): Promise<Result<void, RegistryStoreError>> {
    // Validate inputs
    const validationResult = jwkIdSchema.safeParse({
      jwkId,
      networkId,
    })

    if (!validationResult.success) {
      return err({
        code: "VALIDATION_ERROR",
        message: validationResult.error.issues[0].message,
      })
    }

    const { jwkId: validatedJwkId, networkId: validatedNetworkId } = validationResult.data

    // Convert bigint to hex string (0x + 64 hex chars = 66 chars total)
    const jwkIdString = "0x" + validatedJwkId.toString(16).padStart(64, "0")

    logger.log(`Removing JWK ID for network ${validatedNetworkId.slice(0, 8)}:`, validatedJwkId)

    try {
      // Check if the JWK ID exists before attempting to delete
      const existing = await db
        .select({ id: jwkIds.id })
        .from(jwkIds)
        .where(and(eq(jwkIds.networkId, validatedNetworkId), eq(jwkIds.jwkId, jwkIdString)))
        .limit(1)

      if (existing.length === 0) {
        // Not an error - JWK ID doesn't exist, nothing to remove
        logger.log("JWK ID not found, nothing to remove")
        return ok(undefined)
      }

      await db
        .delete(jwkIds)
        .where(and(eq(jwkIds.networkId, validatedNetworkId), eq(jwkIds.jwkId, jwkIdString)))

      logger.log("JWK ID removed from database")
      return ok(undefined)
    } catch (error) {
      logger.log("Failed to remove JWK ID:", error)
      return err({
        code: "DATABASE_ERROR",
        message: "Failed to remove JWK ID",
        cause: error,
      })
    }
  }

  static async getJwkIds(networkId: string): Promise<Result<JwkId[], RegistryStoreError>> {
    // Validate networkId
    const validationResult = bigIntStringSchema.safeParse(networkId)

    if (!validationResult.success) {
      return err({
        code: "VALIDATION_ERROR",
        message: validationResult.error.issues[0].message,
      })
    }

    const validatedNetworkId = validationResult.data

    try {
      const results = await db.select().from(jwkIds).where(eq(jwkIds.networkId, validatedNetworkId))

      return ok(
        results.map((row) => ({
          id: BigInt(row.jwkId),
          lastUpdated: row.lastUpdated.getTime(),
        })),
      )
    } catch (error) {
      logger.log("Failed to get JWK IDs:", error)
      return err({
        code: "DATABASE_ERROR",
        message: "Failed to get JWK IDs",
        cause: error,
      })
    }
  }
}

export default RegistryStore
