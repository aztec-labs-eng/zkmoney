import express from "express"
import {
  getAllContractInfo,
  loadContractRegistry,
  validateContractExists,
  verifyArtifact,
} from "../utils/contractRegistry.js"
import { NetworkSchema, VerifyArtifactSchema } from "../utils/InputValidation.js"

const router: express.Router = express.Router()

// Endpoint for the new contract registry format (v2)
// This will replace the current get all contracts
router.get("/v2", (req, res) => {
  loadContractRegistry().match(
    (registry) => res.json(registry),
    (error) => res.status(error.statusCode).json({ error: error.message }),
  )
})

// Endpoint to get contract info for a specific network using v2 format
router.get("/v2/:network", (req, res) => {
  const parsedParams = NetworkSchema.safeParse(req.params.network)

  if (!parsedParams.success) {
    res.status(400).json({
      error: "Invalid network. Use testnet, mainnet, or sandbox",
      code: "VALIDATION_ERROR",
    })
    return
  }

  const network = parsedParams.data

  loadContractRegistry()
    .andThen((registry) => getAllContractInfo(registry, network))
    .match(
      (data) => res.json(data),
      (error) =>
        res.status(error.statusCode).json({
          error: error.message,
          code: error.code,
        }),
    )
})

// Endpoint to verify if a client's cached artifact is up-to-date
router.post("/v2/verify-artifact", (req, res) => {
  // validate the body
  const parsedBody = VerifyArtifactSchema.safeParse(req.body)

  if (!parsedBody.success) {
    res.status(400).json({
      error: "Missing required fields. Expected: contractName, version",
      code: "VALIDATION_ERROR",
    })
    return
  }

  const { contractName, version } = parsedBody.data

  // load the contract registry and validate the contract exists
  loadContractRegistry()
    .andThen((registry) => validateContractExists(registry, contractName))
    .andThen((contract) => verifyArtifact(contract.contract, version))
    .match(
      (data) => res.json(data),
      (error) =>
        res.status(error.statusCode).json({
          error: error.message,
          code: error.code,
        }),
    )
})

// Endpoint to expose the contract address (v1 - backward compatibility)
router.get("/*", (req, res) => {
  loadContractRegistry().match(
    (registry) => res.json(registry),
    (error) =>
      res.status(error.statusCode).json({
        error: error.message,
        code: error.code,
      }),
  )
})

export default router
