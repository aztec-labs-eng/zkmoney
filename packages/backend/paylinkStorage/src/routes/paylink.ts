import express from "express"
import type { RequestHandler, Router } from "express"
import PaylinkStore from "../paylinkStore.js"
import rateLimit from "express-rate-limit"

const router: Router = express.Router()

// TODO: This is MVP, add secure input validation, error handling and rate limiting.

// Store encrypted paylink data handler
const storePaylinkHandler: RequestHandler = async (req, res, next) => {
  const { hash, encryptedData } = req.body

  if (!hash || !encryptedData) {
    res.status(400).json({ error: "Missing hash or encryptedData" })
    return
  }

  // Validate hash format (should be a string)
  if (typeof hash !== "string" || typeof encryptedData !== "string") {
    res.status(400).json({ error: "Invalid hash or encryptedData format" })
    return
  }

  console.log("Received store paylink request:", { hash: hash.substring(0, 16) + "..." })

  try {
    PaylinkStore.storePaylink(hash, encryptedData)
    console.log("Successfully stored paylink:", { hash: hash.substring(0, 16) + "..." })
    res.json({ success: true, hash })
  } catch (error) {
    console.error("Failed to store paylink:", { hash, error })
    res.status(500).json({ error: "Failed to store paylink" })
  }
}

// Get encrypted paylink data handler
const getPaylinkHandler: RequestHandler = async (req, res, next) => {
  const { hash } = req.params

  if (!hash) {
    res.status(400).json({ error: "Missing hash parameter" })
    return
  }

  // cast as a string
  const hashString = hash as string

  console.log("Received retrieval request for hash:", hashString.substring(0, 16) + "...")

  try {
    const encryptedData = PaylinkStore.getPaylink(hashString)

    if (!encryptedData) {
      console.log("No paylink found for hash:", hashString.substring(0, 16) + "...")
      res.status(404).json({ error: "Paylink not found" })
      return
    }

    console.log("Successfully retrieved paylink:", {
      hash: hashString.substring(0, 16) + "...",
    })
    res.json({ encryptedData })
  } catch (error) {
    console.error("Failed to retrieve paylink:", { hash, error })
    res.status(500).json({ error: "Failed to retrieve paylink" })
  }
}

// Rate limit configuration
const paylinkRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // limit each IP to 100 requests per windowMs
})

// Routes
router.post("/store", paylinkRateLimit, storePaylinkHandler)
router.get("/:hash", paylinkRateLimit, getPaylinkHandler)

export default router
