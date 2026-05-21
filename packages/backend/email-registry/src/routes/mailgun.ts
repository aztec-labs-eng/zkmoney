// MAILGUN_QUEUE_URL set → enqueue to SQS (durable, async); unset → synchronous Mailgun call.
import FormData from "form-data" // form-data v4.0.1
import Mailgun from "mailgun.js" // mailgun.js v11.1.0
import express, { type Router, type RequestHandler } from "express"
import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs"
import { computeAddress, deriveKeys } from "@aztec/stdlib/keys"
import EscrowStore from "../escrowStore"
import { AZTEC_NODE_URL, EXPECTED_ESCROW_CLASS_ID } from "../utils/constants"
import {
  checkRateLimit,
  isValidAztecAddress,
  isValidEmail,
  isValidPaylink,
  isValidTxHash,
  sanitizeEmail,
  validateContractExists,
} from "../utils/mailHelper"
import { logger } from "../utils/logger.js"
import { type AztecNode, createAztecNodeClient } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/aztec.js/fields"
import { TxHash } from "@aztec/stdlib/tx"
import dotenv from "dotenv"
dotenv.config()

// Message shape consumed by src/lambda/mailgun-deliver.ts (DeliveryMessage).
// Keep the producer here in lockstep with the Lambda's interface.
interface DeliveryMessage {
  paylinkId: string
  to: string
  subject: string
  text?: string
  html?: string
}

// Lazy singletons. Constructing the SQS client costs nothing on the sync path;
// the Mailgun client only matters when MAILGUN_API_KEY is present.
let sqsClient: SQSClient | null = null
function getSqsClient(): SQSClient {
  if (!sqsClient) {
    sqsClient = new SQSClient({ region: process.env.AWS_REGION ?? "eu-west-2" })
  }
  return sqsClient
}

const router: Router = express.Router()

const sendPaylinkEmail: RequestHandler = async (req, res, next) => {
  try {
    // Rate limiting check
    const clientIp = req.ip || req.connection.remoteAddress || "unknown"
    if (!checkRateLimit(clientIp)) {
      res.status(429).json({
        error: "Rate limit exceeded",
        details: "Too many requests. Please try again later.",
      })
      return
    }

    const { email, paylink, txHash, networkId } = req.body

    // Input validation
    if (!email || !paylink || !txHash) {
      res.status(400).json({ error: "Email, paylink, and txHash are required" })
      return
    }

    // Validate email format and security
    if (!isValidEmail(email)) {
      res.status(400).json({ error: "Invalid email format" })
      return
    }

    // Validate transaction hash format
    if (!isValidTxHash(txHash)) {
      res.status(400).json({ error: "Invalid transaction hash format" })
      return
    }

    // Validate paylink URL and domain
    if (!isValidPaylink(paylink)) {
      res.status(400).json({ error: "Invalid paylink URL or domain not allowed" })
      return
    }

    // Parse the paylink URL to get the required parameters
    let paylinkParams
    try {
      const paylinkUrl = new URL(paylink)
      paylinkParams = Object.fromEntries(paylinkUrl.searchParams)
    } catch (error) {
      res.status(400).json({ error: "Invalid paylink URL format" })
      return
    }

    // Validate required parameters exist and are not empty
    if (
      !paylinkParams.secret ||
      !paylinkParams.partial ||
      !paylinkParams.sender ||
      !paylinkParams.token ||
      paylinkParams.secret.trim() === "" ||
      paylinkParams.partial.trim() === "" ||
      paylinkParams.sender.trim() === "" ||
      paylinkParams.token.trim() === ""
    ) {
      res
        .status(400)
        .json({ error: "Paylink missing required parameters (secret, partial, sender, token)" })
      return
    }

    // Validate parameter formats (hex check - allow with or without 0x prefix)
    const isValidHex = (value: string) => {
      // Remove 0x prefix if present
      const cleanValue = value.startsWith("0x") ? value.slice(2) : value
      return /^[a-fA-F0-9]+$/.test(cleanValue) && cleanValue.length > 0
    }

    if (!isValidHex(paylinkParams.secret) || !isValidHex(paylinkParams.partial)) {
      res.status(400).json({ error: "Invalid parameter format in paylink" })
      return
    }

    // Validate sender and token address formats
    if (!isValidAztecAddress(paylinkParams.sender)) {
      res.status(400).json({ error: "Invalid sender address format" })
      return
    }

    if (!isValidAztecAddress(paylinkParams.token)) {
      res.status(400).json({ error: "Invalid token address format" })
      return
    }

    // Initialize the Aztec node with error handling
    let aztecNode: AztecNode
    try {
      aztecNode = createAztecNodeClient(AZTEC_NODE_URL)
    } catch (error) {
      console.error("Failed to connect to Aztec node:", error)
      res.status(503).json({ error: "Service temporarily unavailable" })
      return
    }

    // Get transaction receipt with timeout and error handling
    let receipt
    try {
      receipt = await aztecNode.getTxReceipt(TxHash.fromString(txHash))
      logger.log("Receipt:", receipt)
    } catch (error) {
      console.error("Failed to get transaction receipt:", error)
      res.status(400).json({ error: "Invalid transaction hash or transaction not found" })
      return
    }

    if (!receipt) {
      res.status(400).json({ error: "Transaction not found" })
      return
    }

    // Allow pending or successfully-executed txs through; reject dropped or reverted.
    // Receipt helper methods replace the legacy `TxStatus.SUCCESS` enum compare —
    // SUCCESS moved to `TxExecutionResult` on a separate field after the Aztec stdlib
    // bump; the receipt now exposes both via convenience methods.
    if (receipt.isDropped() || receipt.hasExecutionReverted()) {
      res.status(400).json({ error: "Transaction not successful, not sending email" })
      return
    }

    // To Nail: we can't do this anymore as obsidion accounts are mostly not publicly-deployed.
    // Validate sender contract exists and is deployed
    // const senderValidation = await validateContractExists(aztecNode, paylinkParams.sender, "Sender")
    // if (!senderValidation.isValid) {
    //   res.status(400).json({ error: senderValidation.error })
    //   return
    // }

    // Validate token contract exists and is deployed
    const tokenValidation = await validateContractExists(aztecNode, paylinkParams.token, "Token")
    if (!tokenValidation.isValid) {
      res.status(400).json({ error: tokenValidation.error })
      return
    }

    logger.log("Sender contract validated:", paylinkParams.sender)
    logger.log("Token contract validated:", paylinkParams.token)

    const secretFr = Fr.fromString(paylinkParams.secret)
    const partialFr = Fr.fromString(paylinkParams.partial)

    // Derive keys and compute address with error handling
    let escrowPublicKeys, escrowAddress
    try {
      escrowPublicKeys = (await deriveKeys(secretFr)).publicKeys
      escrowAddress = await computeAddress(escrowPublicKeys, partialFr)
    } catch (error) {
      console.error("Failed to derive keys or compute address:", error)
      res.status(400).json({ error: "Invalid secret or partial parameters" })
      return
    }

    // Fetch the contract instance with error handling
    let contractInstance
    try {
      contractInstance = await aztecNode.getContract(escrowAddress)
      logger.log("Contract instance:", contractInstance)
    } catch (error) {
      console.error("Failed to get contract instance:", error)
      res.status(400).json({ error: "Contract not found or invalid" })
      return
    }

    if (!contractInstance) {
      res.status(400).json({ error: "Contract not found" })
      return
    }

    const classID = contractInstance?.currentContractClassId
    logger.log("Class ID:", classID)

    if (!classID) {
      res.status(400).json({ error: "Contract class ID not found" })
      return
    }

    // skip this in development as class ids could be different from the production ones
    if (process.env.NODE_ENV === "production") {
      if (classID?.toString() !== EXPECTED_ESCROW_CLASS_ID) {
        res.status(400).json({ error: "Contract class ID does not match expected class ID" })
        return
      }
    }

    // Dedup: has this escrow contract already been claimed? EscrowStore methods
    // are async + return neverthrow `Result` after the Drizzle/Postgres migration.
    const hasContractResult = await EscrowStore.hasContractAddress(
      escrowAddress.toString(),
      networkId,
    )
    if (hasContractResult.isErr()) {
      console.error("EscrowStore.hasContractAddress failed:", hasContractResult.error)
      res.status(500).json({ error: "Internal server error" })
      return
    }
    if (hasContractResult.value) {
      const existingResult = await EscrowStore.getEscrowRecord(
        escrowAddress.toString(),
        networkId,
      )
      const existingTxHash = existingResult.isOk() ? existingResult.value?.txHash : undefined
      res.status(400).json({
        error: "Contract address already used",
        details: `This contract address was already used in transaction ${existingTxHash ?? "unknown"}`,
      })
      return
    }

    // Add the contract address to our store
    const addResult = await EscrowStore.addEscrowRecord(
      escrowAddress.toString(),
      txHash,
      networkId,
    )
    if (addResult.isErr()) {
      console.error("EscrowStore.addEscrowRecord failed:", addResult.error)
      res.status(500).json({ error: "Failed to record transaction" })
      return
    }

    const sanitizedEmail = sanitizeEmail(email)
    const subject = "Obsidion Paylink"
    const text = `Hello!
              You have a new paylink!
              ${paylink}
              Someone has sent you an asset to your email address. Please claim this in the obsidion wallet app!`
    const html = `<!DOCTYPE html>
               <html>
               <head>
                 <meta charset="UTF-8">
                 <meta name="viewport" content="width=device-width, initial-scale=1.0">
                 <title>Obsidion Paylink</title>
               </head>
               <body style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
                 <h2 style="color: #333;">Hello!</h2>
                 <p style="color: #666; line-height: 1.6;">You have a new paylink!</p>
                 <div style="text-align: center; margin: 30px 0;">
                   <a href="${paylink}"
                      style="display: inline-block; background-color: #007bff; color: white; padding: 12px 24px; text-decoration: none; border-radius: 5px; font-weight: bold;"
                      target="_blank">
                     Click here to open your Obsidion paylink
                   </a>
                 </div>
                 <p style="color: #666; line-height: 1.6;">Please claim this in the obsidion wallet app!</p>
                 <hr style="border: none; border-top: 1px solid #eee; margin: 30px 0;">
                 <p style="color: #999; font-size: 12px;">
                   If the button doesn't work, copy and paste this link: <br>
                   <a href="${paylink}" style="color: #007bff; word-break: break-all;">${paylink}</a>
                 </p>
               </body>
               </html>`

    // Async path: enqueue to SQS for the mailgun-deliver Lambda/worker.
    // The queue is FIFO with content_based_deduplication = true, so identical
    // bodies sent within a 5-min window are dropped server-side — no explicit
    // MessageDeduplicationId needed. MessageGroupId scopes ordering per paylink.
    const queueUrl = process.env.MAILGUN_QUEUE_URL
    if (queueUrl) {
      const paylinkId = escrowAddress.toString()
      const message: DeliveryMessage = {
        paylinkId,
        to: sanitizedEmail,
        subject,
        text,
        html,
      }
      try {
        await getSqsClient().send(
          new SendMessageCommand({
            QueueUrl: queueUrl,
            MessageBody: JSON.stringify(message),
            MessageGroupId: paylinkId,
          }),
        )
        logger.log("Paylink email enqueued for delivery:", { paylinkId, to: sanitizedEmail })
        res.status(202).json({ success: true, message: "Email queued for delivery" })
      } catch (error) {
        console.error("Failed to enqueue paylink email:", error)
        res.status(500).json({ error: "Failed to queue email", details: {} })
      }
      return
    }

    // Sync path: in-handler Mailgun call. Used on dev / local where the
    // SQS+worker pipeline isn't provisioned.
    if (!process.env.MAILGUN_API_KEY) {
      console.error("MAILGUN_API_KEY not configured and MAILGUN_QUEUE_URL not set")
      res.status(500).json({ error: "Email service not configured" })
      return
    }

    const mailgun = new Mailgun(FormData)
    const mg = mailgun.client({
      username: "api",
      key: process.env.MAILGUN_API_KEY,
      // When you have an EU-domain, you must specify the endpoint:
      // url: "https://api.eu.mailgun.net"
    })

    try {
      const data = await mg.messages.create("mg.obsidion.xyz", {
        from: "Obsidion Wallet <postmaster@mg.obsidion.xyz>",
        to: [sanitizedEmail],
        subject,
        text,
        html,
      })

      logger.log("Email sent successfully:", data)
      res.status(200).json({ success: true, message: "Email sent successfully", data })
    } catch (error) {
      console.error("Error sending email:", error)
      res.status(500).json({ error: "Failed to send email", details: {} })
    }
  } catch (error) {
    console.error("Unexpected error in sendPaylinkEmail:", error)
    res.status(500).json({ error: "Internal server error" })
  }
}

router.post("/send-paylink", sendPaylinkEmail)

export default router
