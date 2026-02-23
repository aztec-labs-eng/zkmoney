import FormData from "form-data" // form-data v4.0.1
import Mailgun from "mailgun.js" // mailgun.js v11.1.0
import express, { type Router, type RequestHandler } from "express"
import { AZTEC_NODE_URL } from "../utils/constants"
import {
  checkRateLimit,
  deriveEscrowAddress,
  isValidEmail,
  isValidPaylink,
  isValidTxHash,
  sanitizeEmail,
  validateContractExists,
} from "../utils/mailHelper"
import { logger } from "../utils/logger.js"
import { type AztecNode, createAztecNodeClient } from "@aztec/aztec.js/node"
import { TxHash, TxStatus } from "@aztec/stdlib/tx"
import dotenv from "dotenv"
import EscrowStore from "../escrowStore.js"
dotenv.config()

const router: Router = express.Router()

const sendPaylinkEmail: RequestHandler = async (req, res, next) => {
  try {
    // Rate limiting check
    const clientIp = req.ip || req.connection.remoteAddress || "unknown"
    const rateLimitResult = checkRateLimit(clientIp)
    if (rateLimitResult.isErr()) {
      res.status(429).json({
        error: rateLimitResult._unsafeUnwrapErr(),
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
    const emailValidation = isValidEmail(email)
    if (emailValidation.isErr()) {
      res.status(400).json({ error: emailValidation._unsafeUnwrapErr() })
      return
    }

    // Validate transaction hash format
    const txHashValidation = isValidTxHash(txHash)
    if (txHashValidation.isErr()) {
      res.status(400).json({ error: txHashValidation._unsafeUnwrapErr() })
      return
    }

    // Validate paylink URL, domain, path, and query parameters
    const paylinkValidation = isValidPaylink(paylink)
    if (paylinkValidation.isErr()) {
      res.status(400).json({ error: paylinkValidation._unsafeUnwrapErr() })
      return
    }

    // Parse the paylink URL to get the required parameters
    // We know this is safe because isValidPaylink already validated it
    const paylinkUrl = new URL(paylink)
    const paylinkParams = Object.fromEntries(paylinkUrl.searchParams)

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

    if (receipt.status !== TxStatus.SUCCESS && receipt.status !== TxStatus.PENDING) {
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
    if (tokenValidation.isErr()) {
      res.status(400).json({ error: tokenValidation._unsafeUnwrapErr() })
      return
    }

    logger.log("Sender contract validated:", paylinkParams.sender)
    logger.log("Token contract validated:", paylinkParams.token)

    // Derive escrow address from secret and partial parameters
    const escrowAddressResult = await deriveEscrowAddress(
      paylinkParams.secret,
      paylinkParams.partial,
    )
    if (escrowAddressResult.isErr()) {
      res.status(400).json({ error: escrowAddressResult._unsafeUnwrapErr() })
      return
    }
    // can unwrap safely because we already checked the result
    const escrowAddress = escrowAddressResult._unsafeUnwrap()

    // Validate escrow contract exists and is deployed with correct class ID
    // This also does not need to be validated anymore, as obsidion accounts are mostly not publicly-deployed.
    // const escrowValidation = await validateContractExists(
    //   aztecNode,
    //   escrowAddress.toString(),
    //   "Escrow",
    // )
    // if (escrowValidation.isErr()) {
    //   res.status(400).json({ error: escrowValidation._unsafeUnwrapErr() })
    //   return
    // }

    // logger.log("Escrow contract validated:", escrowAddress.toString())

    // Check if this contract address has already been used
    const hasAddressResult = await EscrowStore.hasContractAddress(
      escrowAddress.toString(),
      networkId,
    )
    if (hasAddressResult.isErr()) {
      res.status(500).json({ error: hasAddressResult.error })
      return
    }

    if (hasAddressResult.value) {
      const existingRecordResult = await EscrowStore.getEscrowRecord(
        escrowAddress.toString(),
        networkId,
      )
      const txHashDetail = existingRecordResult.match(
        (record) => record?.txHash || "unknown",
        () => "unknown",
      )

      res.status(400).json({
        error: "Contract address already used",
        details: `This contract address was already used in transaction ${txHashDetail}`,
      })
      return
    }

    // Add the contract address to our store
    const addRecordResult = await EscrowStore.addEscrowRecord(
      escrowAddress.toString(),
      txHash,
      networkId,
    )
    if (addRecordResult.isErr()) {
      res.status(500).json({ error: addRecordResult.error.message })
      return
    }

    // Initialize Mailgun with error handling
    if (!process.env.MAILGUN_API_KEY) {
      console.error("MAILGUN_API_KEY not configured")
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

    // Sanitize email before sending
    const sanitizedEmail = sanitizeEmail(email)

    try {
      const data = await mg.messages.create("mg.obsidion.xyz", {
        from: "Obsidion Wallet <postmaster@mg.obsidion.xyz>",
        to: [sanitizedEmail],
        subject: "Obsidion Paylink",
        text: `Hello!
              You have a new paylink!
              ${paylink}
              Someone has sent you an asset to your email address. Please claim this in the obsidion wallet app!`,
        html: `<!DOCTYPE html>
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
               </html>`,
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
