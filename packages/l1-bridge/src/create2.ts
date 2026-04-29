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
 * Compute the deterministic CREATE2 salt for a stealth deposit.
 *
 * create2Salt = keccak256(recipientHash || refundAddress || token)
 *
 * NOTE: this is the CREATE2 deployment salt for the StealthDeposit contract,
 * distinct from the per-deposit stealth-tag `salt` produced by ECDH (see
 * stealth.ts).
 *
 * @param recipientHash The recipient hash (stealth tag-based)
 * @param refundAddress The sender's refund address
 * @param tokenAddress The ERC20 token address
 * @returns The CREATE2 salt as bytes32
 */
export function computeCreate2Salt(
  recipientHash: Hex,
  refundAddress: Address,
  tokenAddress: Address,
): Hex {
  return keccak256(concat([recipientHash, refundAddress, tokenAddress]))
}

/**
 * Compute the CREATE2 address for a StealthDeposit deployment.
 *
 * Uses the standard CREATE2 formula:
 *   address = keccak256(0xff || factory || create2Salt || keccak256(initCode))[12:]
 *
 * @param factoryAddress The StealthDepositFactory address
 * @param create2Salt The CREATE2 deployment salt (see computeCreate2Salt)
 * @param recipientHash The recipient hash for the constructor
 * @param refundAddress The refund address for the constructor
 * @param tokenAddress The token address for the constructor
 * @param portalAddress The portal address for the constructor
 * @param stealthDepositBytecode The compiled StealthDeposit creation bytecode
 * @returns The predicted deployment address
 */
export function computeDepositAddress(
  factoryAddress: Address,
  create2Salt: Hex,
  recipientHash: Hex,
  refundAddress: Address,
  tokenAddress: Address,
  portalAddress: Address,
  stealthDepositBytecode: Hex,
): Address {
  // Encode constructor args: (bytes32, address, address, address)
  const encodedArgs = encodeAbiParameters(
    [{ type: "bytes32" }, { type: "address" }, { type: "address" }, { type: "address" }],
    [recipientHash, refundAddress, tokenAddress, portalAddress],
  )

  // initCode = creationBytecode + encodedArgs
  const initCode = concat([stealthDepositBytecode, encodedArgs])
  const initCodeHash = keccak256(initCode)

  // CREATE2 formula
  const hash = keccak256(concat(["0xff", factoryAddress, create2Salt, initCodeHash]))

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
