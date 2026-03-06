/**
 * SweepManager - Manages CREATE2 stealth deposit addresses and sweeps
 *
 * Parallel to BridgeManager (EIP-7702 flow), this class orchestrates
 * the stealth CREATE2 deposit flow:
 *
 * 1. Compute stealth deposit address (off-chain, no tx needed)
 * 2. User sends tokens to the address
 * 3. Relayer deploys via factory (constructor auto-sweeps)
 *
 * No setup transaction is needed — the deposit address is purely computed.
 */

import {
  createWalletClient,
  createPublicClient,
  http,
  parseEventLogs,
  type WalletClient,
  type PublicClient,
  type Chain,
  type Account,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"

import { computeSalt, computeDepositAddress, loadStealthDepositBytecode } from "./create2.js"
import {
  StealthDepositFactoryAbi,
  ObsidionTokenPortalAbi,
} from "./contracts/index.js"

/**
 * Configuration for the SweepManager
 */
export interface SweepManagerConfig {
  /** L1 RPC URL */
  l1RpcUrl: string
  /** L1 chain ID */
  chainId: bigint
  /** StealthDepositFactory address */
  factoryAddress: `0x${string}`
  /** TokenPortal address */
  portalAddress: `0x${string}`
  /** ERC20 token address */
  tokenAddress: `0x${string}`
}

/**
 * Result of a stealth sweep operation
 */
export interface StealthSweepResult {
  /** Deployed StealthDeposit address */
  depositAddress: `0x${string}`
  /** Amount swept */
  amount: bigint
  /** The recipientHash used */
  recipientHash: `0x${string}`
  /** L1→L2 message leaf index (needed for L2 claim) */
  messageLeafIndex: bigint
  /** The message key emitted by the inbox */
  messageKey: `0x${string}`
  /** Transaction hash of the deploy/sweep tx */
  txHash: `0x${string}`
}

export class SweepManager {
  private config: SweepManagerConfig
  private relayerClient: WalletClient | null = null
  private relayerAccount: Account | null = null
  private relayerChain: Chain | null = null
  private publicClient: PublicClient
  private stealthDepositBytecode: `0x${string}` | null = null

  constructor(config: SweepManagerConfig) {
    this.config = config
    this.publicClient = createPublicClient({
      transport: http(config.l1RpcUrl),
    })
  }

  /**
   * Set the relayer account for submitting transactions
   */
  setRelayer(privateKey: `0x${string}`, chain: Chain): void {
    const account = privateKeyToAccount(privateKey)
    this.relayerAccount = account
    this.relayerChain = chain
    this.relayerClient = createWalletClient({
      account,
      chain,
      transport: http(this.config.l1RpcUrl),
    })
  }

  /**
   * Get the stealth deposit address for given parameters.
   *
   * This is computed entirely off-chain — no transaction needed.
   *
   * @param recipientHash The stealth recipient hash
   * @param refundAddress The sender's refund address
   * @returns The deterministic deposit address
   */
  getStealthDepositAddress(
    recipientHash: `0x${string}`,
    refundAddress: `0x${string}`,
  ): `0x${string}` {
    const bytecode = this.getStealthDepositBytecode()
    const salt = computeSalt(recipientHash, refundAddress, this.config.tokenAddress)

    return computeDepositAddress(
      this.config.factoryAddress,
      salt,
      recipientHash,
      refundAddress,
      this.config.tokenAddress,
      this.config.portalAddress,
      bytecode,
    )
  }

  /**
   * Deploy the StealthDeposit contract via factory, atomically sweeping
   * tokens to the portal.
   *
   * @param salt The deterministic salt
   * @param recipientHash The recipient hash for the L2 claim
   * @param refundAddress The sender's refund address
   * @returns Sweep result with messageLeafIndex for L2 claim
   */
  async submitSweep(
    salt: `0x${string}`,
    recipientHash: `0x${string}`,
    refundAddress: `0x${string}`,
  ): Promise<StealthSweepResult> {
    if (!this.relayerClient || !this.relayerAccount || !this.relayerChain) {
      throw new Error("Relayer not configured")
    }

    // Call factory.deploy
    const txHash = await this.relayerClient.writeContract({
      address: this.config.factoryAddress,
      abi: StealthDepositFactoryAbi,
      functionName: "deploy",
      args: [
        salt,
        recipientHash,
        refundAddress,
        this.config.tokenAddress,
        this.config.portalAddress,
      ],
      account: this.relayerAccount,
      chain: this.relayerChain,
    })

    const receipt = await this.publicClient.waitForTransactionReceipt({ hash: txHash })

    if (receipt.status !== "success") {
      throw new Error(`Stealth sweep failed: ${txHash}`)
    }

    // Parse DepositToAztec event from the portal
    const portalLogs = parseEventLogs({
      abi: ObsidionTokenPortalAbi,
      logs: receipt.logs,
      eventName: "DepositToAztec",
    })

    if (portalLogs.length === 0) {
      throw new Error("DepositToAztec event not found — deposit may have had zero balance")
    }

    const event = portalLogs[0]

    // Parse the deployed address from factory event
    const factoryLogs = parseEventLogs({
      abi: StealthDepositFactoryAbi,
      logs: receipt.logs,
      eventName: "StealthDepositDeployed",
    })

    const depositAddress = factoryLogs.length > 0
      ? factoryLogs[0].args.depositAddress as `0x${string}`
      : "0x0000000000000000000000000000000000000000" as `0x${string}`

    return {
      depositAddress,
      amount: event.args.amount,
      recipientHash: event.args.recipientHash,
      messageLeafIndex: event.args.index,
      messageKey: event.args.key,
      txHash,
    }
  }

  /**
   * Check the ERC20 balance of a deposit address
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

  /**
   * Load and cache the StealthDeposit bytecode
   */
  private getStealthDepositBytecode(): `0x${string}` {
    if (!this.stealthDepositBytecode) {
      this.stealthDepositBytecode = loadStealthDepositBytecode()
    }
    return this.stealthDepositBytecode
  }
}
