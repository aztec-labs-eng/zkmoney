/**
 * L1 Contract Deployment utilities
 *
 * Deploys ObsidionTokenPortal, StealthDepositFactory, and test ERC20 contracts
 */
import { type PublicClient, type WalletClient, type Address, Hex } from "viem";
import { AztecAddress } from "@aztec/aztec.js/addresses";
/** MockERC20 decimals — mirrors USDC (6 decimals) */
export declare const MOCK_TOKEN_DECIMALS = 6;
/**
 * Load compiled contract artifact from Foundry output
 */
declare function loadArtifact(contractName: string): {
    abi: any;
    bytecode: Hex;
};
/**
 * Deployment result with all contract addresses
 */
export interface DeploymentResult {
    tokenPortal: Address;
    testToken: Address;
    registryAddress: Address;
    stealthDepositFactory?: Address;
}
/**
 * Deploy all L1 bridge contracts for testing
 *
 * Note: The portal is deployed but NOT initialized. Call initializePortal()
 * after deploying the L2 bridge to complete the setup.
 *
 * @param walletClient - Wallet client for deploying contracts
 * @param publicClient - Public client for waiting on transactions
 * @param registryAddress - Aztec registry address (from sandbox)
 * @returns Deployment result with all addresses
 */
export declare function deployBridgeContracts(walletClient: WalletClient, publicClient: PublicClient, registryAddress: Address): Promise<DeploymentResult>;
/**
 * Initialize the ObsidionTokenPortal with the L2 bridge address
 *
 * Call this after deploying the L2 bridge to complete the portal setup.
 *
 * @param walletClient - Wallet client for sending transaction
 * @param publicClient - Public client for waiting on transactions
 * @param portalAddress - The deployed portal address
 * @param registryAddress - Aztec registry address
 * @param tokenAddress - The underlying ERC20 token address
 * @param l2BridgeAddress - The L2 bridge contract address (as AztecAddress)
 */
export declare function initializePortal(walletClient: WalletClient, publicClient: PublicClient, portalAddress: Address, registryAddress: Address, tokenAddress: Address, l2BridgeAddress: AztecAddress): Promise<void>;
/**
 * Mint test tokens to an address
 */
export declare function mintTestTokens(walletClient: WalletClient, publicClient: PublicClient, tokenAddress: Address, recipient: Address, amount: bigint): Promise<void>;
export { loadArtifact };
//# sourceMappingURL=deploy.d.ts.map