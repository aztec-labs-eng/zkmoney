import {
  createPublicClient,
  http,
  type PublicClient,
} from "viem"

/**
 * Configuration for the BridgeManager
 *
 * Provides L1 read operations (balance checks) shared across flows.
 */
export interface BridgeManagerConfig {
  /** L1 RPC URL */
  l1RpcUrl: string
  /** L1 chain ID */
  chainId: bigint
  /** BridgePolicy contract address */
  policyAddress: `0x${string}`
  /** TokenPortal contract address */
  portalAddress: `0x${string}`
  /** ERC20 token address */
  tokenAddress: `0x${string}`
  /** L2 bridge contract address */
  l2BridgeAddress: `0x${string}`
}

/**
 * BridgeManager - L1 read operations for the bridge
 *
 * Provides balance checks and EOA status queries. The EIP-7702 setup/sweep
 * flow has been removed; use SweepManager for CREATE2-based deposits.
 */
export class BridgeManager {
  private config: BridgeManagerConfig
  private publicClient: PublicClient

  constructor(config: BridgeManagerConfig) {
    this.config = config
    this.publicClient = createPublicClient({
      transport: http(config.l1RpcUrl),
    })
  }

  /**
   * Update the L2 bridge address after deployment
   */
  setL2BridgeAddress(l2BridgeAddress: `0x${string}`): void {
    this.config.l2BridgeAddress = l2BridgeAddress
  }

  /**
   * Check the token balance of a deposit address
   *
   * @param address The address to check
   * @returns The token balance
   */
  async getDepositBalance(address: `0x${string}`): Promise<bigint> {
    const balance = await this.publicClient.readContract({
      address: this.config.tokenAddress,
      abi: [
        {
          name: "balanceOf",
          type: "function",
          inputs: [{ name: "account", type: "address" }],
          outputs: [{ name: "", type: "uint256" }],
          stateMutability: "view",
        },
      ],
      functionName: "balanceOf",
      args: [address],
    })

    return balance as bigint
  }
}
