import { Address, Hex } from "viem";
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
export declare function computeSalt(recipientHash: Hex, refundAddress: Address, tokenAddress: Address): Hex;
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
export declare function computeDepositAddress(factoryAddress: Address, salt: Hex, recipientHash: Hex, refundAddress: Address, tokenAddress: Address, portalAddress: Address, stealthDepositBytecode: Hex): Address;
/**
 * Load StealthDeposit bytecode from Foundry artifact.
 *
 * This must be called at startup to load the compiled bytecode.
 * The bytecode is needed for CREATE2 address computation.
 *
 * @returns The creation bytecode as a hex string
 */
export declare function loadStealthDepositBytecode(): Hex;
//# sourceMappingURL=create2.d.ts.map