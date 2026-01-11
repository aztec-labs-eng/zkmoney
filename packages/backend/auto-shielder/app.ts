/**
 * Auto-Shield Server
 *
 * This server accepts auto-shield requests and executes them using the AutoShielderAdminService.
 *
 * API Endpoints:
 *   POST /auto-shield - Execute auto-shield for a user
 *   GET /health - Health check
 *
 * Environment Variables:
 *   AZTEC_NODE_URL - Aztec sandbox URL (default: http://localhost:8080)
 *   PORT - Server port (default: 3456)
 */

import express from "express"
import type { Express, Request, Response } from "express"
import cors from "cors"
import { createAztecNodeClient, type AztecNode } from "@aztec/aztec.js/node"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { deriveMasterIncomingViewingSecretKey } from "@aztec/stdlib/keys"
import { AccountManager } from "@aztec/aztec.js/wallet"
import { type AccountWithSecretKey } from "@aztec/aztec.js/account"
import { SchnorrAccountContract } from "@aztec/accounts/schnorr"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import {
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  DEFAULT_CONTRACTS,
  getSponsoredFPCInstance,
  getSponsoredFeePaymentMethod,
  ObsidionWallet,
  AutoShielderAdminService,
  type AutoShieldRequest,
  type AutoShieldResponse,
} from "@obsidion/sdk"
import dotenv from "dotenv"

dotenv.config()

const AZTEC_NODE_URL = process.env.AZTEC_NODE_URL ?? "http://localhost:8080"
const PORT = parseInt(process.env.PORT ?? "3456", 10)

const getAdmin = async (wallet: ObsidionWallet) => {
  // Get deployer account (use first test account)
  const accountsData = await getInitialTestAccountsData()
  const deployerData = accountsData[0]
  const sk = deriveMasterIncomingViewingSecretKey(deployerData.secret)
  const accountContract = new SchnorrAccountContract(sk)
  const deployerManager = await AccountManager.create(
    wallet,
    deployerData.secret,
    accountContract,
    deployerData.salt,
  )

  // Register the deployer's contract instance with the PXE
  const deployerInstance = deployerManager.getInstance()
  const deployerArtifact = await deployerManager.getAccountContract().getContractArtifact()
  await wallet.registerContract(deployerInstance, deployerArtifact, deployerManager.getSecretKey())

  const deployer = await deployerManager.getAccount()
  await wallet.setAccounts([deployer])

  return deployer
}

/**
 * Server state
 */
interface ServerState {
  node: AztecNode
  wallet: ObsidionWallet
  deployer: AccountWithSecretKey
  feePaymentMethod: SponsoredFeePaymentMethod
  isReady: boolean
}

let serverState: ServerState | null = null

/**
 * Initialize the server and wallet.
 */
async function initializeServer(): Promise<ServerState> {
  console.log("Initializing Auto-Shield Server...")
  console.log(`Connecting to Aztec node at ${AZTEC_NODE_URL}`)

  // Create node connection
  const node = createAztecNodeClient(AZTEC_NODE_URL)

  // Create admin wallet
  const wallet = await ObsidionWallet.create(node, {
    dataDirectory: `pxe-auto-shielder-${Date.now()}`,
  })

  // Initialize ContractService
  const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, "sandbox")
  ContractService.resetInstance()
  ContractService.getInstance(storage, wallet.node, wallet.pxe, "sandbox", {
    useHardcodedArtifact: true,
    useLocalArtifactForToken: true,
  })

  const deployer = await getAdmin(wallet)

  // Register sponsored FPC
  const sponsoredFPCInstance = await getSponsoredFPCInstance()
  await wallet.pxe.registerContract({
    instance: sponsoredFPCInstance,
    artifact: SponsoredFPCContractArtifact,
  })
  const feePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)

  // Set FPC on ContractService
  await ContractService.getInstance().setContractAddress(
    DEFAULT_CONTRACTS.obsidionDeployerFPC,
    sponsoredFPCInstance.address,
  )

  console.log("Auto-Shield Server initialized!")
  console.log(`Admin deployer: ${deployer.getAddress().toString()}`)

  return {
    node,
    wallet,
    deployer,
    feePaymentMethod,
    isReady: true,
  }
}

/**
 * Handle auto-shield request.
 */
async function handleAutoShield(request: AutoShieldRequest): Promise<AutoShieldResponse> {
  if (!serverState?.isReady) {
    return { success: false, error: "Server not ready" }
  }

  console.log("\n=== Processing Auto-Shield Request ===")
  console.log(`User: ${request.userAddress}`)
  console.log(`Token: ${request.tokenAddress}`)
  console.log(`Module: ${request.moduleAddress}`)
  console.log(`Amount: ${request.amount}`)

  try {
    const moduleAddress = AztecAddress.fromString(request.moduleAddress)

    // Create the admin service - it will fetch the module instance on-chain
    const adminService = new AutoShielderAdminService(
      serverState.wallet,
      serverState.deployer,
      moduleAddress,
    )

    // Create deploy options
    const deployOptions = {
      from: serverState.deployer.getAddress(),
      fee: { paymentMethod: serverState.feePaymentMethod },
    }

    // Process the request
    const response = await adminService.processAutoShieldRequest(request, deployOptions)
    console.log(`Result: ${response.success ? "SUCCESS" : "FAILED"}`)
    if (response.txHash) {
      console.log(`TxHash: ${response.txHash}`)
    }
    if (response.error) {
      console.log(`Error: ${response.error}`)
    }
    return response
  } catch (error) {
    console.error("Error processing auto-shield:", error)
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

// Create Express app
const app: Express = express()

// CORS configuration
app.use(
  cors({
    credentials: true,
    origin: true,
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    preflightContinue: false,
    optionsSuccessStatus: 204,
  }),
)

// Set additional headers for Private Network requests
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Private-Network", "true")
  next()
})

app.use(express.json())

// Health check endpoint
app.get("/health", async (req: Request, res: Response) => {
  res.json({
    status: serverState?.isReady ? "ready" : "initializing",
    deployer: serverState?.deployer?.getAddress().toString() ?? null,
  })
})

// Auto-shield endpoint
app.post("/auto-shield", async (req: Request, res: Response) => {
  try {
    const request = req.body as AutoShieldRequest
    const response = await handleAutoShield(request)

    res.status(response.success ? 200 : 400).json(response)
  } catch (error) {
    res.status(400).json({
      success: false,
      error: error instanceof Error ? error.message : String(error),
    })
  }
})

// Start server
async function main() {
  console.log("=".repeat(60))
  console.log("Auto-Shield Admin Server")
  console.log("=".repeat(60))

  // Initialize server state
  serverState = await initializeServer()

  // Handle shutdown
  process.on("SIGINT", async () => {
    console.log("\nShutting down...")
    if (serverState?.wallet) {
      await serverState.wallet.pxe.stop()
    }
    process.exit(0)
  })

  // Start listening
  app.listen(PORT, () => {
    console.log(`\nServer listening on http://localhost:${PORT}`)
    console.log("\nEndpoints:")
    console.log(`  GET  /health      - Health check`)
    console.log(`  POST /auto-shield - Execute auto-shield`)
    console.log("\nPress Ctrl+C to stop\n")
  })
}

// Run
main().catch((error) => {
  console.error("Failed to start server:", error)
  process.exit(1)
})

export default app
