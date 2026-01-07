import express from "express"
import { readFileSync } from "fs"
import { fileURLToPath } from "url"
import { dirname, join } from "path"
import { ContractInfoByVersion, ContractRegistry, Network } from "../utils/types.js"
import { getAllContractInfo, verifyArtifact } from "../utils/contractRegistry.js"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

const router: express.Router = express.Router()

// Endpoint for the new contract registry format (v2)
// This will replace the current get all contracts
router.get("/v2", (req, res) => {
  try {
    // fetch deployed contracts from deployed-contracts2.json
    const deployedContracts = JSON.parse(
      readFileSync(join(__dirname, "..", "deployed-contracts2.json"), "utf8"),
    ) as ContractRegistry

    res.json(deployedContracts)
  } catch (error) {
    res.status(500).json({ error: "Failed to load contract registry v2" })
  }
})

// Endpoint to get contract info for a specific network using v2 format
router.get("/v2/:network", (req, res) => {
  try {
    const network = req.params.network as Network
    if (!["testnet", "mainnet", "sandbox"].includes(network)) {
      res.status(400).json({ error: "Invalid network. Use testnet, mainnet, or sandbox" })
      return
    }

    const deployedContracts = JSON.parse(
      readFileSync(join(__dirname, "..", "deployed-contracts2.json"), "utf8"),
    ) as ContractRegistry

    const contractInfo = getAllContractInfo(deployedContracts, network)
    res.json(contractInfo)
  } catch (error) {
    res.status(500).json({ error: "Failed to load contract registry v2" })
  }
})

// Endpoint to verify if a client's cached artifact is up-to-date
router.post("/v2/verify-artifact", (req, res) => {
  try {
    const { contractName, version, network } = req.body

    // Validate required fields
    if (!contractName || !version || !network) {
      res.status(400).json({
        error: "Missing required fields. Expected: contractName, version, network",
      })
      return
    }

    // Validate network
    if (!["testnet", "mainnet", "sandbox"].includes(network)) {
      res.status(400).json({ error: "Invalid network. Use testnet, mainnet, or sandbox" })
      return
    }

    // Validate version format (x.y.z)
    const versionRegex = /^\d+\.\d+\.\d+$/
    if (!versionRegex.test(version)) {
      res.status(400).json({ error: "Invalid version format. Expected format: x.y.z" })
      return
    }

    // Load contract registry, takes like 0.4ms
    const deployedContracts = JSON.parse(
      readFileSync(join(__dirname, "..", "deployed-contracts2.json"), "utf8"),
    ) as ContractRegistry

    // Validate contract name
    if (!(contractName in deployedContracts)) {
      res.status(404).json({
        error: `Contract '${contractName}' not found in registry`,
        availableContracts: Object.keys(deployedContracts),
      })
      return
    }

    // Get the contract and verify the artifact
    const contract = deployedContracts[contractName as keyof ContractRegistry]
    const verificationResult = verifyArtifact(contract, version)

    res.json(verificationResult)
  } catch (error) {
    console.error("Error verifying artifact:", error)
    res.status(500).json({ error: "Failed to verify artifact" })
  }
})

// Endpoint to expose the contract address (v1 - backward compatibility)
router.get("/*", (req, res) => {
  try {
    // fetch deployed contracts from deployed-contracts.json
    const deployedContracts = JSON.parse(
      readFileSync(join(__dirname, "..", "deployed-contracts.json"), "utf8"),
    ) as ContractInfoByVersion

    res.json(deployedContracts)
  } catch (error) {
    res.status(500).json({ error: "Failed to load contract registry v1" })
  }
})

export default router
