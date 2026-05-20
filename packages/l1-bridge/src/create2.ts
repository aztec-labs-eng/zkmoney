/**
 * CREATE2 Address Computation for Stealth Deposits
 *
 * Computes deterministic deployment addresses for StealthDeposit contracts
 * without deploying them. This allows deposit addresses to be displayed
 * to users before any on-chain transaction.
 */
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { getAddress, encodeAbiParameters, keccak256, concat, Address, Hex } from "viem"

/**
 * Compute the deterministic salt for a stealth deposit.
 *
 * salt = keccak256(recipientHash || recoveryAddress || token)
 *
 * Per-resolution uniqueness is already provided by `recipientHash` (which
 * embeds the gateway's per-resolution `salt` from ECDH) and `recoveryAddress`
 * (per-resolution scalar mul of the user's base recovery key), so no explicit
 * nonce is needed here.
 *
 * @param recipientHash The recipient hash
 * @param recoveryAddress The sender's stealth recovery address
 * @param tokenAddress The ERC20 token address
 * @returns The salt as bytes32
 */
export function computeSalt(
  recipientHash: Hex,
  recoveryAddress: Address,
  tokenAddress: Address,
): Hex {
  return keccak256(concat([recipientHash, recoveryAddress, tokenAddress]))
}

/**
 * Compute the CREATE2 address for a StealthDeposit deployment.
 *
 * Uses the standard CREATE2 formula:
 *   address = keccak256(0xff || factory || salt || keccak256(initCode))[12:]
 *
 * @param factoryAddress The StealthDepositFactory address
 * @param salt The deployment salt
 * @param recipientHash The recipient hash for the constructor
 * @param recoveryAddress The stealth recovery address for the constructor
 * @param tokenAddress The token address for the constructor
 * @param portalAddress The portal address for the constructor
 * @param stealthDepositBytecode The compiled StealthDeposit creation bytecode
 * @returns The predicted deployment address
 */
export function computeDepositAddress(
  factoryAddress: Address,
  salt: Hex,
  recipientHash: Hex,
  recoveryAddress: Address,
  tokenAddress: Address,
  portalAddress: Address,
  stealthDepositBytecode: Hex,
): Address {
  // Encode constructor args: (bytes32, address, address, address)
  const encodedArgs = encodeAbiParameters(
    [{ type: "bytes32" }, { type: "address" }, { type: "address" }, { type: "address" }],
    [recipientHash, recoveryAddress, tokenAddress, portalAddress],
  )

  // initCode = creationBytecode + encodedArgs
  const initCode = concat([stealthDepositBytecode, encodedArgs])
  const initCodeHash = keccak256(initCode)

  // CREATE2 formula
  const hash = keccak256(concat(["0xff", factoryAddress, salt, initCodeHash]))

  // Take last 20 bytes (preserve 0x prefix for viem)
  return getAddress(`0x${hash.slice(26)}` as Hex)
}

/**
 * Load StealthDeposit bytecode from Foundry artifact.
 *
 * This must be called at startup to load the compiled bytecode.
 * The bytecode is needed for CREATE2 address computation.
 *
 * @returns The creation bytecode as a hex string
 */
export function loadStealthDepositBytecode(): Hex {
  // Native ESM only — l1-bridge consumers (ens-gateway, bridge-relayer)
  // run via tsx in ESM mode where CommonJS `require` is not available.
  const __filename = fileURLToPath(import.meta.url)
  const __dirname = dirname(__filename)

  const artifactPath = join(__dirname, "..", "out", "StealthDeposit.sol", "StealthDeposit.json")
  const artifact = JSON.parse(readFileSync(artifactPath, "utf-8"))
  return artifact.bytecode.object as Hex
}
