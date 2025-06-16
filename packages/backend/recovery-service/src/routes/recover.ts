import express from "express"
import type { RequestHandler, Router } from "express"
import MasterKeyStore from "../keyStore.js"

const router: Router = express.Router()

// Add a recovery method for an account handler
const addRecoveryHandler: RequestHandler = async (req, res, next) => {
  const { accountId, masterKey, recoveryMethod, recoveryIdentifier } = req.body

  if (!accountId || !masterKey || !recoveryMethod || !recoveryIdentifier) {
    res.status(400).json({
      error: "Missing required fields: accountId, masterKey, recoveryMethod, recoveryIdentifier",
    })
    return
  }

  if (!["zkEmail", "zkPassport", "zkJWT"].includes(recoveryMethod)) {
    res.status(400).json({
      error: "Invalid recovery method. Must be: zkEmail, zkPassport, or zkJWT",
    })
    return
  }

  try {
    MasterKeyStore.addMasterKey(accountId, masterKey, recoveryMethod, recoveryIdentifier)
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

  //need to verify the proof here.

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
  const { jwtSubject } = req.body

  if (!jwtSubject) {
    res.status(400).json({ error: "jwtSubject is required" })
    return
  }

  try {
    const record = MasterKeyStore.recoverMasterKeyByJWT(jwtSubject)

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
