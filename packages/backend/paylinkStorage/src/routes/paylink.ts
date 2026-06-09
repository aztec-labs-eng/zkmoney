import express from "express"
import type { RequestHandler, Router } from "express"
import PaylinkStore from "../paylinkStore.js"
import rateLimit from "express-rate-limit"
import { validateRequest } from "../middleware/validation.js"
import {
  storePaylinkSchema,
  getPaylinkParamsSchema,
  storeConnectSchema,
  getConnectParamsSchema,
  deleteConnectParamsSchema,
  deleteConnectBodySchema,
  type StorePaylinkRequest,
  type GetPaylinkParams,
  type StoreConnectRequest,
  type GetConnectParams,
  type DeleteConnectParams,
  type DeleteConnectBody,
} from "../validation/schemas.js"

const router: Router = express.Router()

// Store encrypted paylink data handler
const storePaylinkHandler: RequestHandler = async (req, res, next) => {
  const { hash, encryptedData } = req.body as StorePaylinkRequest

  try {
    // Store the paylink
    PaylinkStore.storePaylink(hash, encryptedData)

    res.json({
      success: true,
      hash,
      message: "Paylink stored successfully",
    })
  } catch (error) {
    res.status(500).json({
      error: "Failed to store paylink",
      message: error instanceof Error ? error.message : "Unknown error occurred",
    })
  }
}

// Get encrypted paylink data handler
const getPaylinkHandler: RequestHandler = async (req, res, next) => {
  const { hash } = req.params as GetPaylinkParams

  try {
    const encryptedData = PaylinkStore.getPaylink(hash)

    if (!encryptedData) {
      res.status(404).json({
        error: "Paylink not found",
        message: "No paylink exists with the provided hash",
      })
      return
    }

    res.json({
      success: true,
      encryptedData,
    })
  } catch (error) {
    res.status(500).json({
      error: "Failed to retrieve paylink",
      message: error instanceof Error ? error.message : "Unknown error occurred",
    })
  }
}

/* -------------------------------------------------------------------------- */
/*  Handshake-connect handlers (delete-auth + TTL — Unit 1)                   */
/* -------------------------------------------------------------------------- */

// Store an encrypted handshake connect (ciphertext + deletion-key commitment).
const storeConnectHandler: RequestHandler = async (req, res, next) => {
  const { handle, encryptedData, commitment, ttlMs } = req.body as StoreConnectRequest

  try {
    const { expiresAt } = PaylinkStore.storeConnect({
      handle,
      encryptedData,
      commitment,
      ttlMs,
    })

    res.json({
      success: true,
      handle,
      expiresAt,
      message: "Connect stored successfully",
    })
  } catch (error) {
    res.status(500).json({
      error: "Failed to store connect",
      message: error instanceof Error ? error.message : "Unknown error occurred",
    })
  }
}

// Fetch a handshake connect's ciphertext by handle.
const getConnectHandler: RequestHandler = async (req, res, next) => {
  const { handle } = req.params as GetConnectParams

  try {
    const encryptedData = PaylinkStore.getConnect(handle)

    if (!encryptedData) {
      res.status(404).json({
        error: "Connect not found",
        message: "No connect exists with the provided handle (it may have been redeemed or expired)",
      })
      return
    }

    res.json({
      success: true,
      encryptedData,
    })
  } catch (error) {
    res.status(500).json({
      error: "Failed to retrieve connect",
      message: error instanceof Error ? error.message : "Unknown error occurred",
    })
  }
}

// Authenticated, idempotent delete of a handshake connect.
const deleteConnectHandler: RequestHandler = async (req, res, next) => {
  const { handle } = req.params as DeleteConnectParams
  const { deletionKey } = req.body as DeleteConnectBody

  try {
    const result = PaylinkStore.deleteConnect(handle, deletionKey)

    if (result === "forbidden") {
      res.status(403).json({
        error: "Forbidden",
        message: "Deletion proof does not match",
      })
      return
    }

    // Both "deleted" and "alreadyGone" are terminal success states: delete is
    // idempotent, so re-deleting an already-gone connect is NOT an error.
    res.json({
      success: true,
      handle,
      deleted: result === "deleted",
      message: result === "deleted" ? "Connect deleted successfully" : "Connect already gone",
    })
  } catch (error) {
    res.status(500).json({
      error: "Failed to delete connect",
      message: error instanceof Error ? error.message : "Unknown error occurred",
    })
  }
}

// Rate limit configuration
const paylinkRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // limit each IP to 100 requests per windowMs
  message: {
    error: "Too many requests",
    message: "Rate limit exceeded. Please try again later.",
  },
})

// Routes with validation middleware
router.post(
  "/store",
  paylinkRateLimit,
  validateRequest(storePaylinkSchema, "body"),
  storePaylinkHandler,
)

// Handshake-connect routes. Registered BEFORE the catch-all `GET /:hash` so the
// `/connect/...` paths aren't swallowed by the legacy param route. (The legacy
// hash is 28 hex chars and the connect handle is >=32, so even the validators
// don't overlap — but route ordering makes the separation explicit.)
router.post(
  "/connect",
  paylinkRateLimit,
  validateRequest(storeConnectSchema, "body"),
  storeConnectHandler,
)

router.get(
  "/connect/:handle",
  paylinkRateLimit,
  validateRequest(getConnectParamsSchema, "params"),
  getConnectHandler,
)

router.delete(
  "/connect/:handle",
  paylinkRateLimit,
  validateRequest(deleteConnectParamsSchema, "params"),
  validateRequest(deleteConnectBodySchema, "body"),
  deleteConnectHandler,
)

router.get(
  "/:hash",
  paylinkRateLimit,
  validateRequest(getPaylinkParamsSchema, "params"),
  getPaylinkHandler,
)

export default router
