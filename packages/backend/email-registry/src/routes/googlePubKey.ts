import express from "express"
import type { Router } from "express"
import RegistryStore from "../registryStore.js"
import { logger } from "../utils/logger.js"

const router: Router = express.Router()

// Get current stored JWK IDs
router.get("/get-jwk/:networkId", async (req, res) => {
  try {
    const { networkId } = req.params

    logger.log("Getting JWK IDs for network:", networkId.slice(0, 8))

    const jwkIds = RegistryStore.getJwkIds(networkId)
    logger.log("Successfully got JWK IDs:", jwkIds)
    res.json({ success: true, jwkIds })
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message })
  }
})

// Add a new JWK ID
router.post("/add-jwk", async (req, res) => {
  try {
    const { jwkId, networkId } = req.body

    if (!jwkId) {
      res.status(400).json({ success: false, error: "jwkId is required" })
    }

    logger.log("Adding JWK ID:", jwkId, "for network:", networkId.slice(0, 8))

    // Ensure the jwkId is in the correct format
    if (!jwkId.startsWith("0x")) {
      res.status(400).json({ success: false, error: "jwkId must start with 0x" })
    }

    RegistryStore.addJwkId(jwkId as `0x${string}`, networkId)
    res.json({ success: true, message: "JWK ID added successfully" })
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message })
  }
})

// Remove a JWK ID
router.delete("/remove-jwk", async (req, res) => {
  try {
    const { jwkId, networkId } = req.body

    if (!jwkId) {
      res.status(400).json({ success: false, error: "jwkId is required" })
    }

    logger.log("Removing JWK ID:", jwkId, "for network:", networkId.slice(0, 8))

    if (!jwkId.startsWith("0x")) {
      res.status(400).json({ success: false, error: "jwkId must start with 0x" })
    }

    RegistryStore.removeJwkId(jwkId as `0x${string}`, networkId)
    res.json({ success: true, message: "JWK ID removed successfully" })
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message })
  }
})

export default router
