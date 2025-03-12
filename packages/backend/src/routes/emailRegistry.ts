import express from "express"
import type { RequestHandler } from "express"
// import { EmailRegistryService } from "../services/EmailRegistryService"
import RegistryStore from "../utils/registryStore"
import rateLimit from "express-rate-limit"

const router = express.Router()
// const emailRegistryService = new EmailRegistryService()

// TOODO : add fetchGooglePublicKeys here.

// // Initialize the service
// let isInitialized = false
// const initializeService = async () => {
//   if (!isInitialized) {
//     await emailRegistryService.initialize()
//     await emailRegistryService.getOrDeployContract()
//     isInitialized = true
//   }
// }

// // Deploy and initialize email registry
// const deployHandler: RequestHandler = async (req, res, next) => {
//   try {
//     await emailRegistryService.initialize()
//     const contract = await emailRegistryService.getOrDeployContract()

//     // Update Google public keys
//     await emailRegistryService.updateContractJWK_ID(contract)

//     res.json({
//       success: true,
//       message: "Email registry deployed and initialized successfully",
//       contract,
//     })
//   } catch (error) {
//     console.error("Deployment failed:", error)
//     res.status(500).json({
//       success: false,
//       error: error instanceof Error ? error.message : "Unknown error",
//     })
//   }
// }

// // Get contract address
// const getAddressHandler: RequestHandler = async (req, res, next) => {
//   try {
//     const address = RegistryStore.getAddress()
//     if (!address) {
//       res.status(404).json({
//         success: false,
//         error: "Contract not deployed",
//       })
//       return
//     }
//     res.json({ success: true, address })
//   } catch (error) {
//     res.status(500).json({
//       success: false,
//       error: error instanceof Error ? error.message : "Unknown error",
//     })
//   }
// }

// TOODO:
// - addJwkId
// - removeJwkId
// - getJwkIds

// Store mapping handler
const storeMappingHandler: RequestHandler = async (req, res, next) => {
  const { emailHash, subHash } = req.body

  if (!emailHash || !subHash) {
    res.status(400).json({ error: "Missing emailHash or subHash" })
    return
  }

  console.log("Received mapping request:", { emailHash, subHash })

  try {
    RegistryStore.addSubHashMapping(emailHash, subHash)
    console.log("Successfully stored mapping:", { emailHash, subHash })
    res.json({ success: true })
  } catch (error) {
    console.error("Failed to store mapping:", { emailHash, subHash, error })
    res.status(500).json({ error: "Failed to store mapping" })
  }
}

// Get subHash handler
const getSubHashHandler: RequestHandler = async (req, res, next) => {
  const { emailHash } = req.params

  if (!emailHash) {
    res.status(400).json({ error: "Missing emailHash parameter" })
    return
  }

  // Ensure emailHash is in 0x format
  const normalizedEmailHash = emailHash.toLowerCase().startsWith("0x")
    ? emailHash.toLowerCase()
    : `0x${emailHash.toLowerCase()}`

  console.log("Received retrieval request for emailHash:", normalizedEmailHash)

  try {
    const mapping = RegistryStore.getSubHashMapping(normalizedEmailHash)

    if (!mapping) {
      console.log("No mapping found for emailHash:", normalizedEmailHash)
      res.status(404).json({ error: "Mapping not found" })
      return
    }

    console.log("Successfully retrieved mapping:", {
      emailHash: mapping.emailHash,
      subHash: mapping.subHash,
    })
    res.json({ subHash: mapping.subHash })
  } catch (error) {
    console.error("Failed to retrieve mapping:", { emailHash: normalizedEmailHash, error })
    res.status(500).json({ error: "Failed to retrieve mapping" })
  }
}

// // Update JWK ID handler
// const updateJwkIdHandler: RequestHandler = async (req, res, next) => {
//   try {
//     // Initialize service if not already initialized
//     await emailRegistryService.initialize()
//     const contract = await emailRegistryService.getOrDeployContract()

//     // Update the contract JWK IDs
//     await emailRegistryService.updateContractJWK_ID(contract)

//     // Return success
//     res.json({
//       success: true,
//       message: "JWK IDs successfully updated",
//       contractAddress: contract.address.toString(),
//     })
//   } catch (error) {
//     console.error("Failed to update JWK IDs:", error)
//     res.status(500).json({
//       success: false,
//       error: error instanceof Error ? error.message : "Unknown error",
//     })
//   }
// }

// Rate limit configuration
const subHashRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // limit each IP to 100 requests per windowMs
})

// no need
// router.post("/deploy", deployHandler)
// router.get("/address", getAddressHandler)

// router.post("/update-jwk-id", updateJwkIdHandler)

// Routes
router.post("/store-mapping", storeMappingHandler)
router.get("/get-sub-hash/:emailHash", subHashRateLimit, getSubHashHandler)

export default router
