import express from "express"
import RegistryStore from "../utils/registryStore"

const router = express.Router()

// Get current stored JWK IDs
router.get("/get-jwk", async (req, res) => {
  try {
    const jwkIds = RegistryStore.getJwkIds()
    res.json({ success: true, jwkIds })
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message })
  }
})

// Add a new JWK ID
router.post("/add-jwk", async (req, res) => {
  try {
    const { jwkId } = req.body

    if (!jwkId) {
      res.status(400).json({ success: false, error: "jwkId is required" })
    }

    // Ensure the jwkId is in the correct format
    if (!jwkId.startsWith("0x")) {
      res.status(400).json({ success: false, error: "jwkId must start with 0x" })
    }

    RegistryStore.addJwkId(jwkId as `0x${string}`)
    res.json({ success: true, message: "JWK ID added successfully" })
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message })
  }
})

// Remove a JWK ID
router.delete("/remove-jwk", async (req, res) => {
  try {
    const { jwkId } = req.body

    if (!jwkId) {
      res.status(400).json({ success: false, error: "jwkId is required" })
    }

    if (!jwkId.startsWith("0x")) {
      res.status(400).json({ success: false, error: "jwkId must start with 0x" })
    }

    RegistryStore.removeJwkId(jwkId as `0x${string}`)
    res.json({ success: true, message: "JWK ID removed successfully" })
  } catch (error) {
    res.status(500).json({ success: false, error: (error as Error).message })
  }
})

export default router
