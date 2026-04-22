/**
 * Unified Deployment Script
 *
 * This script handles contract deployments for both sandbox and testnet environments.
 * It supports:
 * - Idempotent deployments (safe to re-run)
 * - Partial deployments (include/exclude contracts)
 * - FPC reuse for fee payment
 * - Crash-resilient progress saving
 *
 * Usage:
 *   import { deployContracts } from "./deploy.js"
 *   await deployContracts({ network: Network.SANDBOX, version: "0.6.0" })
 */
import { DeployOptions, DeploymentSummary } from "./deploy.types.js";
/**
 * Deploy contracts to Aztec network
 *
 * @param options - Deployment configuration
 * @returns Summary of all deployments
 *
 * @example
 * // Full sandbox deployment
 * await deployContracts({ network: Network.SANDBOX, version: "0.6.0" })
 *
 * @example
 * // Partial testnet deployment (email registry only)
 * await deployContracts({
 *   network: Network.TESTNET,
 *   version: "0.6.0",
 *   includes: ["emailRegistry"],
 *   adminSecretKey: Fr.fromString("0x..."),
 * })
 */
export declare function deployContracts(options: DeployOptions): Promise<DeploymentSummary>;
//# sourceMappingURL=deploy.d.ts.map