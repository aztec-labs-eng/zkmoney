import express from "express"
import type { RequestHandler, Router } from "express"
import RegistryStore from "../registryStore.js"
import rateLimit from "express-rate-limit"
import { logger } from "../utils/logger.js"

const router: Router = express.Router()

// Store mapping handler
const storeMappingHandler: RequestHandler = async (req, res, next) => {
  const { emailHash, subHash, networkId } = req.body

  if (!emailHash || !subHash) {
    res.status(400).json({ error: "Missing emailHash or subHash" })
    return
  }

  logger.log("Received mapping request:", { emailHash, subHash })

  try {
    RegistryStore.addSubHashMapping(emailHash, subHash, networkId)
    logger.log("Successfully stored mapping:", { emailHash, subHash })
    res.json({ success: true })
  } catch (error) {
    console.error("Failed to store mapping:", { emailHash, subHash, error })
    res.status(500).json({ error: "Failed to store mapping" })
  }
}

// Get subHash handler
const getSubHashHandler: RequestHandler = async (req, res, next) => {
  const { emailHash, networkId } = req.params

  if (!emailHash || !networkId) {
    res.status(400).json({ error: "Missing emailHash or networkId parameter" })
    return
  }

  // Ensure emailHash is in 0x format
  const normalizedEmailHash = emailHash.toLowerCase().startsWith("0x")
    ? emailHash.toLowerCase()
    : `0x${emailHash.toLowerCase()}`

  logger.log("Received retrieval request for emailHash:", normalizedEmailHash)

  try {
    const mapping = RegistryStore.getSubHashMapping(normalizedEmailHash, networkId)

    if (!mapping) {
      logger.log("No mapping found for emailHash:", normalizedEmailHash)
      res.status(404).json({ error: "Mapping not found" })
      return
    }

    logger.log("Successfully retrieved mapping:", {
      emailHash: mapping.emailHash,
      subHash: mapping.subHash,
    })
    res.json({ subHash: mapping.subHash })
  } catch (error) {
    console.error("Failed to retrieve mapping:", { emailHash: normalizedEmailHash, error })
    res.status(500).json({ error: "Failed to retrieve mapping" })
  }
}

// Check if email hash exists handler
const checkEmailHashHandler: RequestHandler = async (req, res, next) => {
  const { emailHash, networkId } = req.params

  if (!emailHash || !networkId) {
    res.status(400).json({ error: "Missing emailHash or networkId parameter" })
    return
  }

  // Ensure emailHash is in 0x format
  const normalizedEmailHash = emailHash.toLowerCase().startsWith("0x")
    ? emailHash.toLowerCase()
    : `0x${emailHash.toLowerCase()}`

  logger.log("Received check request for emailHash:", normalizedEmailHash)

  try {
    const exists = RegistryStore.hasEmailHash(normalizedEmailHash, networkId)

    logger.log("EmailHash check result:", {
      emailHash: normalizedEmailHash,
      exists,
    })
    res.json({ exists })
  } catch (error) {
    console.error("Failed to check emailHash:", { emailHash: normalizedEmailHash, error })
    res.status(500).json({ error: "Failed to check emailHash" })
  }
}

// Rate limit configuration
const subHashRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // limit each IP to 100 requests per windowMs
})

// Routes
router.post("/store-mapping", storeMappingHandler)
router.get("/get-sub-hash/:emailHash/:networkId", subHashRateLimit, getSubHashHandler)
router.get("/check-email-hash/:emailHash/:networkId", subHashRateLimit, checkEmailHashHandler)

export default router
