import express from "express"
import type { Router } from "express"
import RegistryStore from "../registryStore.js"
import { logger } from "../utils/logger.js"
import { jwkNetworkIdSchema, networkISchema } from "../utils/registryStoreHelper.js"

const router: Router = express.Router()

// Get current stored JWK IDs
router.get("/get-jwk/:networkId", async (req, res) => {
  try {
    const result = networkISchema.safeParse(req.params)
    if (!result.success) {
      const errors = result.error.issues.map((err) => ({
        field: err.path.join("."),
        message: err.message,
      }))
      logger.log("Validation failed for get-jwk:", { params: req.params, errors })
      res.status(400).json({ success: false, error: "Validation failed", details: errors })
      return
    }
    const { networkId } = result.data

    logger.log("Getting JWK IDs for network:", networkId.slice(0, 8))

    const jwkIds = RegistryStore.getJwkIds(networkId)
    logger.log("Successfully got JWK IDs:", jwkIds)
    res.json({ success: true, jwkIds })
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message })
  }
})

// Add a new JWK ID

// TODO: this needs to be validated with a secret or something

router.post("/add-jwk", async (req, res) => {
  const jwkNetworkIdResult = jwkNetworkIdSchema.safeParse(req.body)
  if (!jwkNetworkIdResult.success) {
    const errors = jwkNetworkIdResult.error.issues.map((err) => ({
      field: err.path.join("."),
      message: err.message,
    }))
    logger.log("Validation failed for add-jwk:", { body: req.body, errors })
    res.status(400).json({ success: false, error: "Validation failed", details: errors })
    return
  }
  const { jwkId, networkId } = jwkNetworkIdResult.data

  logger.log("Adding JWK ID:", jwkId, "for network:", networkId.slice(0, 8))

  // Ensure the jwkId is in the correct format
  if (!jwkId.startsWith("0x")) {
    res.status(400).json({ success: false, error: "jwkId must start with 0x" })
    return
  }

  const result = RegistryStore.addJwkId(jwkId as `0x${string}`, networkId)

  if (result.isErr()) {
    const error = result.error
    logger.log("Failed to add JWK ID:", error.message)
    res.status(500).json({
      success: false,
      error: error.message,
      code: error.code,
    })
    return
  }

  res.json({ success: true, message: "JWK ID added successfully", jwkId: result.value })
})

// Remove a JWK ID
// TODO: this needs to be validated with a secret or something
// Or not exposed, this is something that only an admin should be doing

router.delete("/remove-jwk", async (req, res) => {
  const jwkNetworkIdResult = jwkNetworkIdSchema.safeParse(req.body)
  if (!jwkNetworkIdResult.success) {
    const errors = jwkNetworkIdResult.error.issues.map((err) => ({
      field: err.path.join("."),
      message: err.message,
    }))
    logger.log("Validation failed for remove-jwk:", { body: req.body, errors })
    res.status(400).json({ success: false, error: "Validation failed", details: errors })
    return
  }
  const { jwkId, networkId } = jwkNetworkIdResult.data

  logger.log("Removing JWK ID:", jwkId, "for network:", networkId.slice(0, 8))

  if (!jwkId.startsWith("0x")) {
    res.status(400).json({ success: false, error: "jwkId must start with 0x" })
    return
  }

  const result = RegistryStore.removeJwkId(jwkId as `0x${string}`, networkId)

  if (result.isErr()) {
    const error = result.error
    logger.log("Failed to remove JWK ID:", error.message)
    res.status(500).json({
      success: false,
      error: error.message,
      code: error.code,
    })
    return
  }

  res.json({ success: true, message: "JWK ID removed successfully" })
})

export default router
