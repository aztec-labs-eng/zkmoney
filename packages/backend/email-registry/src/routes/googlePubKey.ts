import express from "express"
import type { Router } from "express"
import RegistryStore from "../registryStore.js"
import { logger } from "../utils/logger.js"
import { jwkNetworkIdSchema, networkISchema } from "../utils/validationHelper.js"
import RegistryStore2 from "../registryStore2.js"

const router: Router = express.Router()

// Get current stored JWK IDs
router.get("/get-jwk/:networkId", async (req, res) => {
    const validationResult = networkISchema.safeParse(req.params)
    if (!validationResult.success) {
      const errors = validationResult.error.issues.map((err) => ({
        field: err.path.join("."),
        message: err.message,
      }))
      logger.log("Validation failed for get-jwk:", { params: req.params, errors })
      res.status(400).json({ success: false, error: "Validation failed", details: errors })
      return
    }
    const { networkId } = validationResult.data

    logger.log("Getting JWK IDs for network:", networkId.slice(0, 8))

    const jwkIdsResult = await RegistryStore2.getJwkIds(networkId)

    if (jwkIdsResult.isErr()) {
      const error = jwkIdsResult.error
      logger.log("Failed to get JWK IDs:", error.message)
      res.status(500).json({
        success: false,
        error: error.message,
        code: error.code,
      })
      return
    }

    const jwkIds = jwkIdsResult.value
    logger.log("Successfully got JWK IDs:", jwkIds)
    // Convert BigInt to string for JSON serialization
    const serializedJwkIds = jwkIds.map((jwk) => ({
      id: jwk.id.toString(),
      lastUpdated: jwk.lastUpdated,
    }))
    res.json({ success: true, jwkIds: serializedJwkIds })

})

// Add a new JWK ID

// TODO: this needs to be validated with a secret or something

// DEPRECATED

// router.post("/add-jwk", async (req, res) => {
//   const jwkNetworkIdResult = jwkNetworkIdSchema.safeParse(req.body)
//   if (!jwkNetworkIdResult.success) {
//     const errors = jwkNetworkIdResult.error.issues.map((err) => ({
//       field: err.path.join("."),
//       message: err.message,
//     }))
//     logger.log("Validation failed for add-jwk:", { body: req.body, errors })
//     res.status(400).json({ success: false, error: "Validation failed", details: errors })
//     return
//   }
//   const { jwkId, networkId } = jwkNetworkIdResult.data

//   logger.log("Adding JWK ID:", jwkId, "for network:", networkId.slice(0, 8))

//   // Ensure the jwkId is in the correct format
//   if (!jwkId.startsWith("0x")) {
//     res.status(400).json({ success: false, error: "jwkId must start with 0x" })
//     return
//   }

//   const result = await RegistryStore2.addJwkId(jwkId as `0x${string}`, networkId)

//   if (result.isErr()) {
//     const error = result.error
//     logger.log("Failed to add JWK ID:", error.message)
//     res.status(500).json({
//       success: false,
//       error: error.message,
//       code: error.code,
//     })
//     return
//   }

//   res.json({ success: true, message: "JWK ID added successfully", jwkId: result.value })
// })

// // Remove a JWK ID
// // TODO: this needs to be validated with a secret or something
// // Or not exposed, this is something that only an admin should be doing

// // DEPRECATED

// router.delete("/remove-jwk", async (req, res) => {
//   const jwkNetworkIdResult = jwkNetworkIdSchema.safeParse(req.body)
//   if (!jwkNetworkIdResult.success) {
//     const errors = jwkNetworkIdResult.error.issues.map((err) => ({
//       field: err.path.join("."),
//       message: err.message,
//     }))
//     logger.log("Validation failed for remove-jwk:", { body: req.body, errors })
//     res.status(400).json({ success: false, error: "Validation failed", details: errors })
//     return
//   }
//   const { jwkId, networkId } = jwkNetworkIdResult.data

//   logger.log("Removing JWK ID:", jwkId, "for network:", networkId.slice(0, 8))

//   if (!jwkId.startsWith("0x")) {
//     res.status(400).json({ success: false, error: "jwkId must start with 0x" })
//     return
//   }

//   const result = await RegistryStore2.removeJwkId(jwkId as `0x${string}`, networkId)

//   if (result.isErr()) {
//     const error = result.error
//     logger.log("Failed to remove JWK ID:", error.message)
//     res.status(500).json({
//       success: false,
//       error: error.message,
//       code: error.code,
//     })
//     return
//   }

//   res.json({ success: true, message: "JWK ID removed successfully" })
// })

export default router
