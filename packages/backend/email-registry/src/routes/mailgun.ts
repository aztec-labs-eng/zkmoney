import FormData from "form-data" // form-data v4.0.1
import Mailgun from "mailgun.js" // mailgun.js v11.1.0
import dotenv from "dotenv"
import express, { type Router, type RequestHandler } from "express"
import {
  createAztecNodeClient,
  deriveKeys,
  Fr,
  TxHash,
  TxStatus,
  type AztecNode,
  AztecAddress,
} from "@aztec/aztec.js"
import { computeAddress } from "@aztec/stdlib/keys"
import EscrowStore from "../escrowStore"

const AZTEC_NODE_URL = "http://localhost:8080"
//TODO: include the real node address

//TODO: Make these env variables
const EXPECTED_ESCROW_CLASS_ID =
  "0x0ddf1c242bff5569ca9b18f6614a72695f4dae166cda4ad9b61b64af8b80ff28"
const EXPECTED_TOKEN_CLASS_ID = "0x1d7e0214484f375fd04f15478f20c9274d7ac7d9c3e6ce4efa690743e31cf258"
//TODO: make this dynamic so we do not have to update everytime

const NETWORK_ID = "sandbox" // TODO: make this configurable

// Security Configuration
const RATE_LIMIT_WINDOW = 15 * 60 * 1000 // 15 minutes
const RATE_LIMIT_MAX_REQUESTS = 10 // Max requests per window per IP
const MAX_EMAIL_LENGTH = 254 // RFC 5321 limit
const MAX_PAYLINK_LENGTH = 2048 // Reasonable URL length limit
const MAX_TX_HASH_LENGTH = 66 // 0x + 64 hex characters
const AZTEC_ADDRESS_LENGTH = 66 // 0x + 64 hex characters for Aztec addresses
const ALLOWED_PAYLINK_DOMAINS = [
  "localhost",
  "127.0.0.1",
  "obsidion.xyz",
  "app.obsidion.xyz",
  "staging.obsidion.xyz",
]

// Rate limiting store (in production, use Redis or similar)
const rateLimitStore = new Map<string, { count: number; resetTime: number }>()

// Export for testing purposes
export const clearRateLimitStore = () => {
  rateLimitStore.clear()
}

// Input validation helpers
const isValidEmail = (email: string): boolean => {
  if (!email || typeof email !== "string" || email.length > MAX_EMAIL_LENGTH) {
    return false
  }

  // Basic email regex - more comprehensive than simple checks
  const emailRegex =
    /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/

  // Check for email injection attempts
  if (email.includes("\n") || email.includes("\r") || email.includes("\0")) {
    return false
  }

  return emailRegex.test(email)
}

const isValidTxHash = (txHash: string): boolean => {
  if (!txHash || typeof txHash !== "string") {
    return false
  }

  // Check length and format
  if (txHash.length !== MAX_TX_HASH_LENGTH || !txHash.startsWith("0x")) {
    return false
  }

  // Check if remaining characters are valid hex
  const hexPart = txHash.slice(2)
  return /^[a-fA-F0-9]+$/.test(hexPart)
}

const isValidAztecAddress = (address: string): boolean => {
  if (!address || typeof address !== "string") {
    return false
  }

  // Check length and format for Aztec addresses
  if (address.length !== AZTEC_ADDRESS_LENGTH || !address.startsWith("0x")) {
    return false
  }

  // Check if remaining characters are valid hex
  const hexPart = address.slice(2)
  return /^[a-fA-F0-9]+$/.test(hexPart)
}

const isValidPaylink = (paylink: string): boolean => {
  if (!paylink || typeof paylink !== "string" || paylink.length > MAX_PAYLINK_LENGTH) {
    return false
  }

  try {
    const url = new URL(paylink)

    // Check protocol
    if (!["http:", "https:"].includes(url.protocol)) {
      return false
    }

    // Check domain whitelist
    const hostname = url.hostname.toLowerCase()
    const isAllowedDomain = ALLOWED_PAYLINK_DOMAINS.some((domain) => {
      // For localhost and 127.0.0.1, allow any port in development
      if (
        (domain === "localhost" || domain === "127.0.0.1") &&
        (hostname === "localhost" || hostname === "127.0.0.1")
      ) {
        return true
      }
      // For other domains, exact match or subdomain match
      return hostname === domain || hostname.endsWith("." + domain)
    })

    if (!isAllowedDomain) {
      return false
    }

    return true
  } catch {
    return false
  }
}

const sanitizeEmail = (email: string): string => {
  // Remove any potential injection characters
  return email.replace(/[\r\n\0]/g, "").trim()
}

const checkRateLimit = (ip: string): boolean => {
  const now = Date.now()
  const clientData = rateLimitStore.get(ip)

  if (!clientData || now > clientData.resetTime) {
    // Reset or initialize
    rateLimitStore.set(ip, {
      count: 1,
      resetTime: now + RATE_LIMIT_WINDOW,
    })
    return true
  }

  if (clientData.count >= RATE_LIMIT_MAX_REQUESTS) {
    return false
  }

  clientData.count++
  return true
}

// Validate that an address corresponds to a deployed contract
const validateContractExists = async (
  aztecNode: AztecNode,
  address: string,
  contractType: string,
): Promise<{ isValid: boolean; error?: string }> => {
  try {
    if (!isValidAztecAddress(address)) {
      return { isValid: false, error: `Invalid ${contractType} address format` }
    }

    const aztecAddress = AztecAddress.fromString(address)
    const contractInstance = await aztecNode.getContract(aztecAddress)

    if (!contractInstance) {
      return { isValid: false, error: `${contractType} contract not found` }
    }

    if (contractType === "Escrow") {
      if (contractInstance.currentContractClassId?.toString() !== EXPECTED_ESCROW_CLASS_ID) {
        return { isValid: false, error: "Escrow contract has invalid class ID" }
      }
    } else if (contractType === "Token") {
      if (contractInstance.currentContractClassId?.toString() !== EXPECTED_TOKEN_CLASS_ID) {
        return { isValid: false, error: "Token contract has invalid class ID" }
      }
    }

    // Additional validation: check if contract has a valid class ID
    if (!contractInstance.currentContractClassId) {
      return { isValid: false, error: `${contractType} contract has no class ID` }
    }

    return { isValid: true }
  } catch (error) {
    console.error(`Error validating ${contractType} contract:`, error)
    return { isValid: false, error: `Failed to validate ${contractType} contract` }
  }
}

// Clean up expired rate limit entries periodically
setInterval(() => {
  const now = Date.now()
  for (const [ip, data] of rateLimitStore.entries()) {
    if (now > data.resetTime) {
      rateLimitStore.delete(ip)
    }
  }
}, RATE_LIMIT_WINDOW)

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

    const { email, paylink, txHash } = req.body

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
      aztecNode = await createAztecNodeClient(AZTEC_NODE_URL)
    } catch (error) {
      console.error("Failed to connect to Aztec node:", error)
      res.status(503).json({ error: "Service temporarily unavailable" })
      return
    }

    // Get transaction receipt with timeout and error handling
    let receipt
    try {
      receipt = await aztecNode.getTxReceipt(TxHash.fromString(txHash))
      console.log("Receipt:", receipt)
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

    // Validate sender contract exists and is deployed
    const senderValidation = await validateContractExists(aztecNode, paylinkParams.sender, "Sender")
    if (!senderValidation.isValid) {
      res.status(400).json({ error: senderValidation.error })
      return
    }

    // Validate token contract exists and is deployed
    const tokenValidation = await validateContractExists(aztecNode, paylinkParams.token, "Token")
    if (!tokenValidation.isValid) {
      res.status(400).json({ error: tokenValidation.error })
      return
    }

    console.log("Sender contract validated:", paylinkParams.sender)
    console.log("Token contract validated:", paylinkParams.token)

    // Derive keys and compute address with error handling
    let escrowPublicKeys, escrowAddress
    try {
      escrowPublicKeys = (await deriveKeys(Fr.fromString(paylinkParams.secret))).publicKeys
      escrowAddress = await computeAddress(escrowPublicKeys, Fr.fromString(paylinkParams.partial))
    } catch (error) {
      console.error("Failed to derive keys or compute address:", error)
      res.status(400).json({ error: "Invalid secret or partial parameters" })
      return
    }

    // Fetch the contract instance with error handling
    let contractInstance
    try {
      contractInstance = await aztecNode.getContract(escrowAddress)
      console.log("Contract instance:", contractInstance)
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
    console.log("Class ID:", classID)

    if (!classID) {
      res.status(400).json({ error: "Contract class ID not found" })
      return
    }

    if (classID?.toString() !== EXPECTED_ESCROW_CLASS_ID) {
      res.status(400).json({ error: "Contract class ID does not match expected class ID" })
      return
    }

    // Check if this contract address has already been used (with proper error handling)
    try {
      if (EscrowStore.hasContractAddress(escrowAddress.toString(), NETWORK_ID)) {
        const existingRecord = EscrowStore.getEscrowRecord(escrowAddress.toString(), NETWORK_ID)
        res.status(400).json({
          error: "Contract address already used",
          details: `This contract address was already used in transaction ${existingRecord?.txHash}`,
        })
        return
      }
    } catch (error) {
      console.error("Error checking escrow store:", error)
      res.status(500).json({ error: "Internal server error" })
      return
    }

    // Add the contract address to our store
    try {
      EscrowStore.addEscrowRecord(escrowAddress.toString(), txHash, NETWORK_ID)
    } catch (error) {
      console.error("Error adding to escrow store:", error)
      res.status(500).json({ error: "Failed to record transaction" })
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

      console.log("Email sent successfully:", data)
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
