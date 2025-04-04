import express from "express"
import type { RequestHandler, Router } from "express"
import RegistryStore from "../registryStore.js"
import rateLimit from "express-rate-limit"

const router: Router = express.Router()

// Store email-to-subhash mapping handler
const storeEmailSubHashMappingHandler: RequestHandler = async (req, res, next) => {
  const { emailHash, subHash, networkId } = req.body

  if (!emailHash || !subHash) {
    res.status(400).json({ error: "Missing emailHash or subHash" })
    return
  }

  console.log("Received email-to-subhash mapping request:", { emailHash, subHash })

  try {
    RegistryStore.addSubHashMapping(emailHash, subHash, networkId)
    console.log("Successfully stored email-to-subhash mapping:", { emailHash, subHash })
    res.json({ success: true })
  } catch (error) {
    console.error("Failed to store email-to-subhash mapping:", { emailHash, subHash, error })
    res.status(500).json({ error: "Failed to store email-to-subhash mapping" })
  }
}

// Store subhash-to-inithash mapping handler
const storeSubHashInitHashMappingHandler: RequestHandler = async (req, res, next) => {
  const { subHash, initHash, networkId } = req.body

  if (!subHash || !initHash) {
    res.status(400).json({ error: "Missing subHash or initHash" })
    return
  }

  console.log("Received subhash-to-inithash mapping request:", { subHash, initHash })

  try {
    RegistryStore.addInitHashMapping(subHash, initHash, networkId)
    console.log("Successfully stored subhash-to-inithash mapping:", { subHash, initHash })
    res.json({ success: true })
  } catch (error) {
    console.error("Failed to store subhash-to-inithash mapping:", { subHash, initHash, error })
    res.status(500).json({ error: "Failed to store subhash-to-inithash mapping" })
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

  console.log("Received retrieval request for emailHash:", normalizedEmailHash)

  try {
    const mapping = RegistryStore.getSubHashMapping(normalizedEmailHash, networkId)

    if (!mapping) {
      console.log("No mapping found for emailHash:", normalizedEmailHash)
      res.status(404).json({ error: "Mapping not found" })
      return
    }

    console.log("Successfully retrieved mapping:", {
      emailHash: mapping.emailHash,
      subHash: mapping.subHash,
    })
    
    // Return the subHash
    res.json({ subHash: mapping.subHash })
  } catch (error) {
    console.error("Failed to retrieve mapping:", { emailHash: normalizedEmailHash, error })
    res.status(500).json({ error: "Failed to retrieve mapping" })
  }
}

// Get initHash handler
const getInitHashHandler: RequestHandler = async (req, res, next) => {
  const { subHash, networkId } = req.params

  if (!subHash || !networkId) {
    res.status(400).json({ error: "Missing subHash or networkId parameter" })
    return
  }

  // Ensure subHash is in 0x format
  const normalizedSubHash = subHash.toLowerCase().startsWith("0x")
    ? subHash.toLowerCase()
    : `0x${subHash.toLowerCase()}`

  console.log("Received retrieval request for initHash with subHash:", normalizedSubHash)

  try {
    const mapping = RegistryStore.getInitHashMapping(normalizedSubHash, networkId)

    if (!mapping) {
      console.log("No initHash mapping found for subHash:", normalizedSubHash)
      res.status(404).json({ error: "InitHash mapping not found" })
      return
    }

    console.log("Successfully retrieved initHash mapping:", {
      subHash: mapping.subHash,
      initHash: mapping.initHash,
    })
    
    // Return the initHash
    res.json({ initHash: mapping.initHash })
  } catch (error) {
    console.error("Failed to retrieve initHash mapping:", { subHash: normalizedSubHash, error })
    res.status(500).json({ error: "Failed to retrieve initHash mapping" })
  }
}

// Combined endpoint to get both subHash and initHash in one call
const getSubHashAndInitHashHandler: RequestHandler = async (req, res, next) => {
  const { emailHash, networkId } = req.params

  if (!emailHash || !networkId) {
    res.status(400).json({ error: "Missing emailHash or networkId parameter" })
    return
  }

  // Ensure emailHash is in 0x format
  const normalizedEmailHash = emailHash.toLowerCase().startsWith("0x")
    ? emailHash.toLowerCase()
    : `0x${emailHash.toLowerCase()}`

  console.log("Received combined retrieval request for emailHash:", normalizedEmailHash)

  try {
    const subHashMapping = RegistryStore.getSubHashMapping(normalizedEmailHash, networkId)

    if (!subHashMapping) {
      console.log("No subHash mapping found for emailHash:", normalizedEmailHash)
      res.status(404).json({ error: "SubHash mapping not found" })
      return
    }

    // Now get the initHash using the subHash
    const initHashMapping = RegistryStore.getInitHashMapping(subHashMapping.subHash, networkId)

    // Prepare the response
    const response: { subHash: string; initHash?: string } = {
      subHash: subHashMapping.subHash
    }

    // Include initHash if available
    if (initHashMapping) {
      response.initHash = initHashMapping.initHash
      console.log("Successfully retrieved combined mapping with initHash:", response)
    } else {
      console.log("Successfully retrieved subHash only (no initHash found):", response)
    }
    
    res.json(response)
  } catch (error) {
    console.error("Failed to retrieve combined mapping:", { emailHash: normalizedEmailHash, error })
    res.status(500).json({ error: "Failed to retrieve combined mapping" })
  }
}

// Rate limit configuration
const apiRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // limit each IP to 100 requests per windowMs
})

// Routes
router.post("/store-mapping", storeEmailSubHashMappingHandler)
router.post("/store-init-hash", storeSubHashInitHashMappingHandler)
router.get("/get-sub-hash/:emailHash/:networkId", apiRateLimit, getSubHashHandler)
router.get("/get-init-hash/:subHash/:networkId", apiRateLimit, getInitHashHandler)
router.get("/get-combined/:emailHash/:networkId", apiRateLimit, getSubHashAndInitHashHandler)

export default router
