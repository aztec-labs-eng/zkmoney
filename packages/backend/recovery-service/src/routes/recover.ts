import express from "express"
import type { RequestHandler, Router } from "express"
import MasterKeyStore from "../keyStore.js"
import { getEmailHashFromJwt } from "@obsidion/kernel"
import { proveJwt } from "../services/proveJwt.js"

const router: Router = express.Router()

// Add a recovery method for an account handler
const addRecoveryHandler: RequestHandler = async (req, res, next) => {
  const { accountId, masterKey, recoveryMethod, recoveryIdentifier, jwt, teeId } = req.body

  //for the adding we will use the same identifier in the jwt which is the email hash for now.

  if (!accountId || !masterKey || !recoveryMethod || !recoveryIdentifier || !teeId) {
    res.status(400).json({
      error: "Missing required fields: accountId, masterKey, recoveryMethod, recoveryIdentifier",
    })
    return
  }
  console.log("passed checks")

  //check that the teeId matches the one in the body
  if (BigInt(teeId) !== BigInt(MasterKeyStore.getTeeId())) {
    res.status(400).json({
      error: "Tee ID does not match the one in the body",
    })
    return
  }
  console.log("passed teeId check")

  //from the jwt, see if the email hash matches the recoveryIdentifier
  //is this good enough?
  //or do we have to verify the jwt here too? will not do that for now.
  const emailHash = await getEmailHashFromJwt(jwt)
  console.log("emailHash", emailHash)
  console.log("recoveryIdentifier", BigInt(recoveryIdentifier))
  if (emailHash !== BigInt(recoveryIdentifier)) {
    res.status(400).json({
      error: "Email hash does not match the recovery identifier",
    })
    return
  }
  console.log("passed email hash check")

  if (!["zkEmail", "zkPassport", "zkJWT"].includes(recoveryMethod)) {
    res.status(400).json({
      error: "Invalid recovery method. Must be: zkEmail, zkPassport, or zkJWT",
    })
    return
  }
  console.log("passed recovery method check", recoveryMethod)

  try {
    // Use the calculated emailHash instead of recoveryIdentifier for consistency
    MasterKeyStore.addMasterKey(accountId, masterKey, recoveryMethod, emailHash.toString())
    res.status(201).json({
      success: true,
      message: `Added ${recoveryMethod} recovery for account ${accountId}`,
      teeId: MasterKeyStore.getTeeId(),
    })
  } catch (error) {
    console.error("Error adding recovery method:", error)
    res.status(500).json({ error: "Internal server error" })
  }
}

// Recover master key using email handler
const recoverEmailHandler: RequestHandler = async (req, res, next) => {
  const { email, jwt } = req.body

  if (!email) {
    res.status(400).json({ error: "Email is required" })
    return
  }

  try {
    const record = MasterKeyStore.recoverMasterKeyByEmail(email)

    if (!record) {
      res.status(404).json({
        error: "No recovery method found for this email",
      })
      return
    }

    if (record.isRevoked) {
      res.status(403).json({
        error: "This recovery method has been revoked",
      })
      return
    }

    res.json({
      success: true,
      masterKey: record.masterKey,
      recoveryMethod: record.recoveryMethod,
      addedAt: record.addedAt,
      hasBeenRecovered: record.hasBeenRecovered,
      teeId: MasterKeyStore.getTeeId(),
    })
  } catch (error) {
    console.error("Error recovering by email:", error)
    res.status(500).json({ error: "Internal server error" })
  }
}

// Recover master key using passport handler
const recoverPassportHandler: RequestHandler = async (req, res, next) => {
  const { firstName, lastName, dob } = req.body

  if (!firstName || !lastName || !dob) {
    res.status(400).json({
      error: "firstName, lastName, and dob are required",
    })
    return
  }

  try {
    const record = MasterKeyStore.recoverMasterKeyByPassport(firstName, lastName, dob)

    if (!record) {
      res.status(404).json({
        error: "No recovery method found for these passport details",
      })
      return
    }

    if (record.isRevoked) {
      res.status(403).json({
        error: "This recovery method has been revoked",
      })
      return
    }

    res.json({
      success: true,
      masterKey: record.masterKey,
      recoveryMethod: record.recoveryMethod,
      addedAt: record.addedAt,
      hasBeenRecovered: record.hasBeenRecovered,
      teeId: MasterKeyStore.getTeeId(),
    })
  } catch (error) {
    console.error("Error recovering by passport:", error)
    res.status(500).json({ error: "Internal server error" })
  }
}

// Recover master key using JWT handler
const recoverJwtHandler: RequestHandler = async (req, res, next) => {
  const { jwt, expectedNonce, processedJwt } = req.body

  if (!jwt) {
    res.status(400).json({ error: "jwt is required" })
    return
  }

  const prover = new proveJwt()
  const proofValid = await prover.proveJwt(jwt, expectedNonce, processedJwt)

  if (!proofValid) {
    res.status(400).json({ error: "Invalid JWT" })
    return
  }

  const emailHash = await getEmailHashFromJwt(jwt)

  try {
    const record = MasterKeyStore.recoverMasterKeyByJWT(emailHash.toString())

    if (!record) {
      res.status(404).json({
        error: "No recovery method found for this JWT subject",
      })
      return
    }

    if (record.isRevoked) {
      res.status(403).json({
        error: "This recovery method has been revoked",
      })
      return
    }

    res.json({
      success: true,
      masterKey: record.masterKey,
      recoveryMethod: record.recoveryMethod,
      addedAt: record.addedAt,
      hasBeenRecovered: record.hasBeenRecovered,
      teeId: MasterKeyStore.getTeeId(),
    })
  } catch (error) {
    console.error("Error recovering by JWT:", error)
    res.status(500).json({ error: "Internal server error" })
  }
}

// Mark recovery as used handler
const markRecoveredHandler: RequestHandler = async (req, res, next) => {
  const { accountId, recoveryMethod } = req.body

  if (!accountId || !recoveryMethod) {
    res.status(400).json({
      error: "accountId and recoveryMethod are required",
    })
    return
  }

  try {
    const success = MasterKeyStore.markAsRecovered(accountId, recoveryMethod)

    if (!success) {
      res.status(404).json({
        error: "Recovery method not found or already revoked",
      })
      return
    }

    res.json({
      success: true,
      message: `Marked ${recoveryMethod} as recovered for account ${accountId}`,
    })
  } catch (error) {
    console.error("Error marking as recovered:", error)
    res.status(500).json({ error: "Internal server error" })
  }
}

// Revoke recovery method handler
const revokeRecoveryHandler: RequestHandler = async (req, res, next) => {
  const { accountId, recoveryMethod } = req.body

  if (!accountId || !recoveryMethod) {
    res.status(400).json({
      error: "accountId and recoveryMethod are required",
    })
    return
  }

  try {
    const success = MasterKeyStore.revokeRecoveryMethod(accountId, recoveryMethod)

    if (!success) {
      res.status(404).json({
        error: "Recovery method not found",
      })
      return
    }

    res.json({
      success: true,
      message: `Revoked ${recoveryMethod} for account ${accountId}`,
    })
  } catch (error) {
    console.error("Error revoking recovery method:", error)
    res.status(500).json({ error: "Internal server error" })
  }
}

// Get TEE info handler
const getTeeInfoHandler: RequestHandler = async (req, res, next) => {
  try {
    res.json({
      success: true,
      teeId: MasterKeyStore.getTeeId(),
      accounts: MasterKeyStore.getAllAccounts().length,
    })
  } catch (error) {
    console.error("Error getting TEE info:", error)
    res.status(500).json({ error: "Internal server error" })
  }
}

// Get all accounts handler (testing)
const getAllAccountsHandler: RequestHandler = async (req, res, next) => {
  try {
    const accounts = MasterKeyStore.getAllAccounts()
    res.json({
      success: true,
      accounts,
      count: accounts.length,
      teeId: MasterKeyStore.getTeeId(),
    })
  } catch (error) {
    console.error("Error getting all accounts:", error)
    res.status(500).json({ error: "Internal server error" })
  }
}

// Clear all data handler (testing)
const clearAllDataHandler: RequestHandler = async (req, res, next) => {
  try {
    MasterKeyStore.clearAll()
    res.json({
      success: true,
      message: "All recovery data cleared",
    })
  } catch (error) {
    console.error("Error clearing data:", error)
    res.status(500).json({ error: "Internal server error" })
  }
}

// Routes
router.post("/add-recovery", addRecoveryHandler)
router.post("/recover/email", recoverEmailHandler)
router.post("/recover/passport", recoverPassportHandler)
router.post("/recover/jwt", recoverJwtHandler)
router.post("/mark-recovered", markRecoveredHandler)
router.post("/revoke", revokeRecoveryHandler)
router.get("/tee-info", getTeeInfoHandler)
router.get("/test/accounts", getAllAccountsHandler)
router.delete("/test/clear-all", clearAllDataHandler)

export default router
