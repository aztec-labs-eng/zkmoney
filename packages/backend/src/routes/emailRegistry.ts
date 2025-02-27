import express from "express"
import type { RequestHandler } from "express"
import { EmailRegistryService } from "../services/EmailRegistryService"
import RegistryStore from "../utils/registryStore"

const router = express.Router()
const emailRegistryService = new EmailRegistryService()

// Initialize the service
let isInitialized = false
const initializeService = async () => {
  if (!isInitialized) {
    await emailRegistryService.initialize()
    await emailRegistryService.getOrDeployContract()
    isInitialized = true
  }
}

// Deploy and initialize email registry
const deployHandler: RequestHandler = async (req, res, next) => {
  try {
    await emailRegistryService.initialize()
    const contract = await emailRegistryService.getOrDeployContract()

    // Update Google public keys
    await emailRegistryService.updateContractJWK_ID(contract)

    const contractAddress = contract.address.toString()

    res.json({
      success: true,
      message: "Email registry deployed and initialized successfully",
      contractAddress,
    })
  } catch (error) {
    console.error("Deployment failed:", error)
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    })
  }
}

// Get contract address
const getAddressHandler: RequestHandler = async (req, res, next) => {
  try {
    const address = RegistryStore.getAddress()
    if (!address) {
      res.status(404).json({
        success: false,
        error: "Contract not deployed",
      })
      return
    }
    res.json({ success: true, address })
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    })
  }
}

router.post("/deploy", deployHandler)
router.get("/address", getAddressHandler)

export default router
