import express, { Request, Response, Router } from "express"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { logger } from "@obsidion/sdk"
import { FPCManager } from "../FPCManager.js"
import { BridgeFeeJuiceRequest, BridgeResult } from "../index.js"
import { Fr } from "@aztec/aztec.js/fields"

// This is a POC of what it will be like to bridge fee juice to users, without them needing to use a L1 wallet.

// REQUIREMENTS:

/**
 * Create bridge routes with an initialized FPCManager instance
 * @param feeWallet - An initialized FPCManager instance
 */
export function createBridgeRouter(feeWallet: FPCManager): Router {
  const router: Router = express.Router()

  /**
   * POST /fees/api/bridge
   * Bridge fee juice from L1 to L2 and return claim secrets
   *
   * This endpoint:
   * 1. Bridges fee juice from L1 to L2 on behalf of the user
   * 2. Returns the claim secrets so the user can claim the fee juice themselves
   * 3. Does NOT automatically claim - user must claim with the returned secrets
   */
  router.post("/", async (req: Request, res: Response) => {
    try {
      const request: BridgeFeeJuiceRequest = req.body

      // Validate request
      if (!request.recipient || !request.amount) {
        return res.status(400).json({
          error: "Missing required fields: recipient, amount",
        })
      }

      logger.log("Bridging fee juice:", request)

      const bridgingService = feeWallet.getBridgeHandler()

      // Parse recipient address and amount
      const recipient = AztecAddress.fromString(request.recipient)
      const amount = BigInt(request.amount)

      // Bridge tokens - this will mint on L1 (if local) and bridge to L2
      // We pass mint: true for local testing, set to false for production
      const isLocal = process.env.NETWORK === "local"

      logger.log("Bridging tokens from L1 to L2...")
      const bridgeResult = await bridgingService.bridge(
        amount,
        recipient,
        true, // Only mint for local testing TESTING
        120,
        feeWallet.getDeployerAccount(), // No account needed since we're not claiming yet
      )

      logger.log("Bridge successful, returning claim info to user")

      // Return the claim secrets to the user
      // User will use these to claim the fee juice on L2
      return res.json({
        claimAmount: bridgeResult.claimAmount.toString(),
        claimSecret: bridgeResult.claimSecret.toString(),
        messageHash: bridgeResult.messageHash,
        messageLeafIndex: bridgeResult.messageLeafIndex.toString(),
        recipient: request.recipient,
        estimatedWaitTime: 120, // seconds - time for L1->L2 message to be ready
      })
    } catch (error: any) {
      logger.error("Error bridging fee juice:", error)
      return res.status(500).json({
        error: "Failed to bridge fee juice",
        message: error.message,
      })
    }
  })

  /**
   * POST /fees/api/bridge/claim
   * Claim bridged fee juice on L2 (optional - user can also claim themselves)
   *
   * This endpoint allows the service to claim on behalf of the user if needed.
   * Normally, users should claim themselves using the secrets from the /bridge endpoint.
   */
  router.post("/claim", async (req: Request, res: Response) => {
    try {
      const { claimAmount, claimSecret, messageLeafIndex, recipient } = req.body

      // Validate request
      if (!claimAmount || !claimSecret || !messageLeafIndex || !recipient) {
        return res.status(400).json({
          error: "Missing required fields: claimAmount, claimSecret, messageLeafIndex, recipient",
        })
      }

      logger.log("Claiming fee juice on L2...")

      const bridgingService = feeWallet.getBridgeHandler()
      const claimAddress = feeWallet.getDeployerAccount().getAddress()

      // Parse values
      const recipientAddress = AztecAddress.fromString(recipient)
      const bridgeResult: BridgeResult = {
        claimAmount: BigInt(claimAmount),
        claimSecret: Fr.fromString(claimSecret),
        messageHash: req.body.messageHash || "0x00",
        messageLeafIndex: BigInt(messageLeafIndex),
      }

      // Claim the fee juice
      await bridgingService.claim(bridgeResult, recipientAddress, claimAddress, true)

      return res.json({
        success: true,
        recipient: recipient,
      })
    } catch (error: any) {
      logger.error("Error claiming fee juice:", error)
      return res.status(500).json({
        error: "Failed to claim fee juice",
        message: error.message,
      })
    }
  })

  return router
}

export default createBridgeRouter
