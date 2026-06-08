import express from "express"
import type { RequestHandler, Router } from "express"
import PaylinkStore from "../paylinkStore.js"
import rateLimit from "express-rate-limit"
import { validateRequest } from "../middleware/validation.js"
import {
  storePaylinkSchema,
  getPaylinkParamsSchema,
  storeBlobSchema,
  getBlobParamsSchema,
  deleteBlobParamsSchema,
  deleteBlobBodySchema,
  type StorePaylinkRequest,
  type GetPaylinkParams,
  type StoreBlobRequest,
  type GetBlobParams,
  type DeleteBlobParams,
  type DeleteBlobBody,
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
/*  Handshake-blob handlers (delete-auth + TTL — Unit 1)                      */
/* -------------------------------------------------------------------------- */

// Store an encrypted handshake blob (ciphertext + deletion-key commitment).
const storeBlobHandler: RequestHandler = async (req, res, next) => {
  const { handle, encryptedData, commitment, deviceId, ttlMs } = req.body as StoreBlobRequest

  try {
    const { expiresAt } = PaylinkStore.storeBlob({
      handle,
      encryptedData,
      commitment,
      deviceId,
      ttlMs,
    })

    res.json({
      success: true,
      handle,
      expiresAt,
      message: "Blob stored successfully",
    })
  } catch (error) {
    res.status(500).json({
      error: "Failed to store blob",
      message: error instanceof Error ? error.message : "Unknown error occurred",
    })
  }
}

// Fetch a handshake blob's ciphertext by handle.
const getBlobHandler: RequestHandler = async (req, res, next) => {
  const { handle } = req.params as GetBlobParams

  try {
    const encryptedData = PaylinkStore.getBlob(handle)

    if (!encryptedData) {
      res.status(404).json({
        error: "Blob not found",
        message: "No blob exists with the provided handle (it may have been redeemed or expired)",
      })
      return
    }

    res.json({
      success: true,
      encryptedData,
    })
  } catch (error) {
    res.status(500).json({
      error: "Failed to retrieve blob",
      message: error instanceof Error ? error.message : "Unknown error occurred",
    })
  }
}

// Authenticated, idempotent delete of a handshake blob.
const deleteBlobHandler: RequestHandler = async (req, res, next) => {
  const { handle } = req.params as DeleteBlobParams
  const { deletionKey } = req.body as DeleteBlobBody

  try {
    const result = PaylinkStore.deleteBlob(handle, deletionKey)

    if (result === "forbidden") {
      res.status(403).json({
        error: "Forbidden",
        message: "Deletion proof does not match",
      })
      return
    }

    // Both "deleted" and "alreadyGone" are terminal success states: delete is
    // idempotent, so re-deleting an already-gone blob is NOT an error.
    res.json({
      success: true,
      handle,
      deleted: result === "deleted",
      message: result === "deleted" ? "Blob deleted successfully" : "Blob already gone",
    })
  } catch (error) {
    res.status(500).json({
      error: "Failed to delete blob",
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

// Handshake-blob routes. Registered BEFORE the catch-all `GET /:hash` so the
// `/blob/...` paths aren't swallowed by the legacy param route. (The legacy
// hash is 28 hex chars and the blob handle is >=32, so even the validators
// don't overlap — but route ordering makes the separation explicit.)
router.post("/blob", paylinkRateLimit, validateRequest(storeBlobSchema, "body"), storeBlobHandler)

router.get(
  "/blob/:handle",
  paylinkRateLimit,
  validateRequest(getBlobParamsSchema, "params"),
  getBlobHandler,
)

router.delete(
  "/blob/:handle",
  paylinkRateLimit,
  validateRequest(deleteBlobParamsSchema, "params"),
  validateRequest(deleteBlobBodySchema, "body"),
  deleteBlobHandler,
)

router.get(
  "/:hash",
  paylinkRateLimit,
  validateRequest(getPaylinkParamsSchema, "params"),
  getPaylinkHandler,
)

export default router
