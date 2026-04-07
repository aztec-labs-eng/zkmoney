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

import { getAddress, encodeAbiParameters, keccak256, concat } from "viem"

/**
 * Compute the deterministic salt for a stealth deposit.
 *
 * salt = keccak256(recipientHash || refundAddress || token)
 *
 * @param recipientHash The recipient hash (stealth tag-based)
 * @param refundAddress The sender's refund address
 * @param tokenAddress The ERC20 token address
 * @returns The salt as bytes32
 */
export function computeSalt(
  recipientHash: `0x${string}`,
  refundAddress: `0x${string}`,
  tokenAddress: `0x${string}`,
): `0x${string}` {
  return keccak256(
    concat([
      recipientHash as `0x${string}`,
      (`0x${refundAddress.slice(2).padStart(40, "0")}`) as `0x${string}`,
      (`0x${tokenAddress.slice(2).padStart(40, "0")}`) as `0x${string}`,
    ]),
  )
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
 * @param refundAddress The refund address for the constructor
 * @param tokenAddress The token address for the constructor
 * @param portalAddress The portal address for the constructor
 * @param stealthDepositBytecode The compiled StealthDeposit creation bytecode
 * @returns The predicted deployment address
 */
export function computeDepositAddress(
  factoryAddress: `0x${string}`,
  salt: `0x${string}`,
  recipientHash: `0x${string}`,
  refundAddress: `0x${string}`,
  tokenAddress: `0x${string}`,
  portalAddress: `0x${string}`,
  stealthDepositBytecode: `0x${string}`,
): `0x${string}` {
  // Encode constructor args: (bytes32, address, address, address)
  const encodedArgs = encodeAbiParameters(
    [
      { type: "bytes32" },
      { type: "address" },
      { type: "address" },
      { type: "address" },
    ],
    [recipientHash, refundAddress, tokenAddress, portalAddress],
  )

  // initCode = creationBytecode + encodedArgs
  const initCode = concat([stealthDepositBytecode, encodedArgs])
  const initCodeHash = keccak256(initCode)

  // CREATE2 formula
  const hash = keccak256(
    concat([
      "0xff" as `0x${string}`,
      factoryAddress,
      salt,
      initCodeHash,
    ]),
  )

  // Take last 20 bytes
  return getAddress(`0x${hash.slice(26)}`)
}

/**
 * Load StealthDeposit bytecode from Foundry artifact.
 *
 * This must be called at startup to load the compiled bytecode.
 * The bytecode is needed for CREATE2 address computation.
 *
 * @returns The creation bytecode as a hex string
 */
export function loadStealthDepositBytecode(): `0x${string}` {
  // Native ESM only — l1-bridge consumers (ens-gateway, bridge-relayer)
  // run via tsx in ESM mode where CommonJS `require` is not available.
  const __filename = fileURLToPath(import.meta.url)
  const __dirname = dirname(__filename)

  const artifactPath = join(__dirname, "..", "out", "StealthDeposit.sol", "StealthDeposit.json")
  const artifact = JSON.parse(readFileSync(artifactPath, "utf-8"))
  return artifact.bytecode.object as `0x${string}`
}
