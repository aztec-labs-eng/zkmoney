/**
 * Bridge Service - Orchestrates the full L1→L2 bridging flow
 *
 * This service combines L1 operations (via BridgeManager) and L2 operations
 * (via L2Claimer) to provide a complete CEX-style deposit experience.
 *
 * Extends ServiceContractBase to provide L2 bridge contract deployment capabilities.
 */

import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { deriveKeys } from "@aztec/aztec.js/keys"
import { getContractInstanceFromInstantiationParams } from "@aztec/aztec.js/contracts"
import { createLogger, type Logger } from "@aztec/foundation/log"
import {
  BridgeManager,
  SweepManager,
  type SetupResult,
  type SetupSignatures,
  type SweepResult,
  type StealthSweepResult,
  type BridgeManagerConfig,
  type SweepManagerConfig,
} from "@obsidion/l1-bridge"
import { L2Claimer, type L2ClaimerConfig, type ClaimParams, type StealthClaimParams, type PaylinkParams } from "./L2Claimer.js"
import { L1Withdrawer, type L1WithdrawerConfig } from "./L1Withdrawer.js"
import { ServiceContractBase, ObsidionTokenBridgeContract, type ContractName } from "@obsidion/sdk"
import type { ObsidionWalletBackend } from "../../src/ObsidionWalletBackend.js"
import type { BaseAccount } from "@aztec/aztec.js/account"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import type { TxReceipt } from "@aztec/stdlib/tx"
import type { Chain } from "viem"
import type { BridgeResult, UserRegistration } from "./types.js"
import type { SendInteractionOptions } from "@aztec/aztec.js/contracts"

/**
 * Configuration for BridgeService
 */
export interface BridgeServiceConfig {
  /** L1 BridgeManager configuration */
  l1Config: BridgeManagerConfig
  /** Relayer private key (for sponsoring L1 txs) */
  relayerPrivateKey: `0x${string}`
  /** L1 chain definition */
  l1Chain: Chain
  /** L1 chain ID (for bridge deployment) */
  l1ChainId: bigint
  /** Timeout for L2 operations (in seconds) */
  l2TimeoutSeconds?: number
  /** Whether running in sandbox mode */
  isSandbox?: boolean
  /** StealthDepositFactory address (optional — enables stealth deposits) */
  factoryAddress?: `0x${string}`
}

/**
 * Parameters for deploying the L2 bridge
 *
 * Note: tokenAddress can be AztecAddress.ZERO initially. Use setToken() after
 * deploying the token contract with the bridge as minter.
 */
export interface DeployL2BridgeParams {
  /** Admin address (can update bridge config) */
  adminAddress?: AztecAddress
  /** L2 token contract address (can be ZERO initially, set later via setToken) */
  tokenAddress: AztecAddress
  /** L1 portal contract address */
  portalAddress: `0x${string}`
}

/**
 * Bridge Service - Complete L1→L2 flow orchestration
 *
 * Extends ServiceContractBase to provide L2 bridge contract deployment.
 *
 * ## Flow
 *
 * 1. **Deploy L2 Bridge** (one-time)
 *    - Deploy ObsidionTokenBridge contract on L2
 *    - Set bridge as minter on the L2 token contract
 *
 * 2. **Setup (one-time per user)**
 *    - User signs EIP-7702 authorization + init params (client-side)
 *    - Relayer submits setup tx (sponsors gas)
 *
 * 3. **Deposit (each deposit)**
 *    - User transfers ERC20 to deposit EOA
 *    - Relayer detects deposit and sweeps to portal
 *    - Relayer waits for L1→L2 message
 *    - Relayer claims tokens on L2
 *
 * ## Security Model
 *
 * - **L1**: User signs; relayer only sponsors gas
 * - **L2**: Relayer claims on user's behalf (permissionless with correct params)
 * - **Custody**: User's L1 EOA is controlled by their L2 secret key
 */
export class BridgeService extends ServiceContractBase {
  private bridgeManager: BridgeManager
  private sweepManager?: SweepManager
  private l2Claimer?: L2Claimer
  private l1Withdrawer?: L1Withdrawer
  private serviceLogger: Logger
  private serviceConfig: BridgeServiceConfig
  private adminAccount: BaseAccount

  constructor(
    config: BridgeServiceConfig,
    wallet: ObsidionWalletBackend,
    adminAccount: BaseAccount,
  ) {
    // Initialize ServiceContractBase with "obsidionTokenBridge" as the contract name
    super("obsidionTokenBridge", wallet, undefined, adminAccount)

    this.serviceConfig = config
    this.adminAccount = adminAccount
    this.serviceLogger = createLogger("BridgeService")

    // Initialize L1 manager (EIP-7702 flow)
    this.bridgeManager = new BridgeManager(config.l1Config)
    // Use `as any` to avoid viem type conflicts between @aztec/viem and viem
    this.bridgeManager.setRelayer(config.relayerPrivateKey, config.l1Chain as any)

    // Initialize SweepManager (CREATE2 stealth flow) if factory address is configured
    if (config.factoryAddress) {
      const sweepConfig: SweepManagerConfig = {
        l1RpcUrl: config.l1Config.l1RpcUrl,
        chainId: config.l1Config.chainId,
        factoryAddress: config.factoryAddress,
        portalAddress: config.l1Config.portalAddress,
        tokenAddress: config.l1Config.tokenAddress,
      }
      this.sweepManager = new SweepManager(sweepConfig)
      this.sweepManager.setRelayer(config.relayerPrivateKey, config.l1Chain as any)
    }
  }

  /**
   * Deploy the L2 bridge contract
   *
   * New deployment flow (mutable config):
   * 1. Deploy bridge with token=ZERO (or placeholder)
   * 2. Deploy token with bridge as minter
   * 3. Call setToken() to update bridge config
   *
   * @param params - Deployment parameters (admin, token, portal address)
   * @param sendOptions - Optional send options for the deployment transaction
   * @returns The deployed bridge contract
   */
  async deployL2Bridge(
    params: DeployL2BridgeParams,
    sendOptions?: SendInteractionOptions,
  ): Promise<ObsidionTokenBridgeContract> {
    const adminAddress = params.adminAddress ?? this.adminAccount.getAddress()

    this.serviceLogger.info("Deploying L2 bridge contract...")
    this.serviceLogger.info(`  Admin: ${adminAddress.toString()}`)
    this.serviceLogger.info(`  Token: ${params.tokenAddress.toString()}`)
    this.serviceLogger.info(`  Portal: ${params.portalAddress}`)
    this.serviceLogger.info(`  L1 Chain ID: ${this.serviceConfig.l1ChainId}`)

    // Deploy using parent class method
    // Constructor: constructor(admin, token, portal, l1_chain_id)
    const deployed = await this.deployContract(
      [
        adminAddress,
        params.tokenAddress,
        EthAddress.fromString(params.portalAddress),
        new Fr(this.serviceConfig.l1ChainId),
      ],
      sendOptions,
    )

    if (!deployed) {
      throw new Error("Failed to deploy L2 bridge contract")
    }

    this.serviceLogger.info(`L2 bridge deployed at: ${deployed.address.toString()}`)

    // Initialize L2 claimer now that bridge is deployed
    await this.initializeL2Claimer()

    return deployed as ObsidionTokenBridgeContract
  }

  /**
   * Set the token address on the bridge (admin only)
   *
   * Use this after deploying the token with the bridge as minter.
   * This also initializes the L2Claimer with the token address.
   *
   * @param tokenAddress - The L2 token contract address
   * @param sendOptions - Optional send options
   * @returns Transaction receipt
   */
  async setToken(
    tokenAddress: AztecAddress,
    sendOptions?: SendInteractionOptions,
  ): Promise<TxReceipt> {
    const bridge = await this.getBridgeContract()

    this.serviceLogger.info(`Setting token on bridge to: ${tokenAddress.toString()}`)

    const receipt = await bridge.methods
      .set_token(tokenAddress)
      .send(sendOptions ?? { from: this.adminAccount.getAddress() })

    this.serviceLogger.info(`Token set successfully: ${receipt.txHash.toString()}`)

    // Store token address and initialize L2Claimer
    this.tokenAddress = tokenAddress
    await this.initializeL2Claimer()

    return receipt
  }

  /** Token address (set after setToken is called) */
  private tokenAddress?: AztecAddress

  /**
   * Initialize L2 claimer after bridge deployment
   *
   * Note: This requires tokenAddress to be set. Call initializeL2Claimer()
   * after setToken() to ensure the claimer has the full config.
   */
  private async initializeL2Claimer(): Promise<void> {
    if (!this.tokenAddress) {
      this.serviceLogger.warn("L2Claimer not initialized - tokenAddress not set")
      return
    }

    const bridgeAddress = await this.getContractAddress()
    const bridgeArtifact = await this.contractService.getArtifactForContract(this.contractName)

    const l2Config: L2ClaimerConfig = {
      bridgeAddress,
      bridgeArtifact,
      tokenAddress: this.tokenAddress,
      portalAddress: this.serviceConfig.l1Config.portalAddress,
      l1ChainId: this.serviceConfig.l1ChainId,
      timeoutSeconds: this.serviceConfig.l2TimeoutSeconds ?? 300,
      isSandbox: this.serviceConfig.isSandbox ?? true,
    }

    this.l2Claimer = new L2Claimer(
      this.wallet as ObsidionWalletBackend,
      this.adminAccount,
      l2Config,
    )
  }

  /**
   * Initialize L2 claimer with a specific token address
   *
   * Use this when the token address is known (after deploying token).
   */
  async initializeL2ClaimerWithToken(tokenAddress: AztecAddress): Promise<void> {
    this.tokenAddress = tokenAddress
    await this.initializeL2Claimer()
  }

  /**
   * Initialize the L1 Withdrawer using node info for outbox/rollup addresses.
   *
   * Called lazily on first use of withdrawFromL1.
   */
  private async initializeL1Withdrawer(): Promise<void> {
    const nodeInfo = await (this.wallet as ObsidionWalletBackend).node.getNodeInfo()
    const outboxAddress = nodeInfo.l1ContractAddresses.outboxAddress.toString() as `0x${string}`
    const rollupAddress = nodeInfo.l1ContractAddresses.rollupAddress.toString() as `0x${string}`

    const l1WithdrawerConfig: L1WithdrawerConfig = {
      portalAddress: this.serviceConfig.l1Config.portalAddress,
      tokenAddress: this.serviceConfig.l1Config.tokenAddress,
      outboxAddress,
      rollupAddress,
      l1RpcUrl: this.serviceConfig.l1Config.l1RpcUrl,
      relayerPrivateKey: this.serviceConfig.relayerPrivateKey,
      l1Chain: this.serviceConfig.l1Chain,
      timeoutSeconds: this.serviceConfig.l2TimeoutSeconds ?? 300,
      isSandbox: this.serviceConfig.isSandbox ?? true,
    }

    this.l1Withdrawer = new L1Withdrawer(
      (this.wallet as ObsidionWalletBackend).node,
      this.wallet as ObsidionWalletBackend,
      this.adminAccount,
      l1WithdrawerConfig,
    )
  }

  /**
   * Ensure the bridge and token contract artifacts are registered on the PXE.
   *
   * Must be called before processDeposit / claimOnL2Paylink so the PXE can resolve
   * public_dispatch during transaction simulation.
   */
  async registerBridgeContracts(): Promise<void> {
    console.log("[registerBridgeContracts] Ensuring contracts are registered on PXE...")
    const bridgeAddress = await this.getContractAddress()
    console.log(`[registerBridgeContracts] Bridge address: ${bridgeAddress.toString()}`)
    await this.contractService.registerContractWithAddress(bridgeAddress, "obsidionTokenBridge")

    if (this.tokenAddress) {
      console.log(`[registerBridgeContracts] Token address: ${this.tokenAddress.toString()}`)
      await this.contractService.registerContractWithAddress(this.tokenAddress, "USDC")
    } else {
      console.warn("[registerBridgeContracts] WARNING: tokenAddress is not set on BridgeService!")
    }
    console.log("[registerBridgeContracts] Done")
  }

  /**
   * Get the L2 bridge contract address
   */
  async getBridgeAddress(): Promise<AztecAddress> {
    return this.getContractAddress()
  }

  /**
   * Get the L2 bridge contract
   */
  async getBridgeContract(): Promise<ObsidionTokenBridgeContract> {
    return (await this.getContract()) as ObsidionTokenBridgeContract
  }

  /**
   * Get the L1 BridgeManager for direct L1 operations
   */
  getBridgeManager(): BridgeManager {
    return this.bridgeManager
  }

  /**
   * Register a paylink contract on the relayer's PXE.
   *
   * Must be called before processDeposit when the recipient is a paylink contract,
   * so the relayer's PXE can resolve the contract during the L2 claim.
   *
   * @param paylinkSecret - Secret used to derive the paylink's public keys
   * @param constructorArgs - The same args passed to getContractInstanceFromInstantiationParams
   */
  async registerPaylinkContractBridge(
    paylinkSecret: Fr,
    constructorArgs: unknown[],
    paylinkType: ContractName = "l1SendToEmail",
  ): Promise<AztecAddress> {
    const artifact = await this.contractService.getArtifactForContract(paylinkType)
    const bridgeAddress = await this.getContractAddress()
    const instance = await getContractInstanceFromInstantiationParams(artifact, {
      constructorArgs,
      salt: new Fr(0n),
      publicKeys: (await deriveKeys(paylinkSecret)).publicKeys,
      deployer: bridgeAddress,
    })
    console.log("instance paylink, bridge: ", instance.address.toString())
    const register = await (this.wallet as ObsidionWalletBackend).registerContract(
      instance,
      artifact,
      paylinkSecret,
    )
    console.log("register: ", register)
    this.serviceLogger.info(`Registered paylink contract at: ${instance.address.toString()}`)
    return instance.address
  }

  /**
   * Get the L2 Claimer for direct L2 operations
   * @throws Error if bridge has not been deployed yet
   */
  getL2Claimer(): L2Claimer {
    if (!this.l2Claimer) {
      throw new Error("L2 claimer not initialized. Deploy the bridge first with deployL2Bridge()")
    }
    return this.l2Claimer
  }

  // ===========================================================================
  // L1 Operations (delegated to BridgeManager)
  // ===========================================================================

  /**
   * Get the deposit EOA address for a user
   *
   * @param secretKey The user's Aztec secret key
   * @param derivationIndex The EOA derivation index
   * @returns The deposit EOA address
   */
  getDepositAddress(secretKey: Fr, derivationIndex: number): `0x${string}` {
    return this.bridgeManager.getDepositAddress(secretKey, derivationIndex)
  }

  /**
   * Create signatures for setting up a deposit EOA (client-side operation)
   *
   * PRIVACY: The recipientHash is computed off-chain. Only the hash goes on-chain.
   *
   * @param secretKey The user's Aztec secret key
   * @param aztecRecipient The L2 recipient address
   * @param derivationIndex The EOA derivation index
   * @returns Signatures needed for setup
   */
  async createSetupSignatures(
    secretKey: Fr,
    aztecRecipient: AztecAddress,
    derivationIndex: number,
  ): Promise<SetupSignatures> {
    return this.bridgeManager.createSetupSignatures(secretKey, aztecRecipient, derivationIndex)
  }

  /**
   * Submit setup transaction (relayer operation)
   * Installs EIP-7702 delegation and initializes recipientHash
   *
   * PRIVACY: Only the recipientHash is sent on-chain. The raw L2 address
   * is never exposed in the transaction calldata.
   *
   * @param signatures The signatures from createSetupSignatures
   * @returns Setup result
   */
  async setupDepositEOA(signatures: SetupSignatures): Promise<SetupResult> {
    this.serviceLogger.info(`Setting up deposit EOA`)
    this.serviceLogger.info(`  EOA address: ${signatures.eoaAddress}`)
    this.serviceLogger.info(`  Derivation index: ${signatures.derivationIndex}`)

    const result = await this.bridgeManager.submitSetup(signatures)

    this.serviceLogger.info(`Setup complete: ${result.txHash}`)
    this.serviceLogger.info(`  Recipient hash: ${result.recipientHash}`)

    return result
  }

  /**
   * Sweep tokens from deposit EOA to portal (relayer operation)
   *
   * @param eoaAddress The deposit EOA address
   * @returns Sweep result with messageLeafIndex for L2 claim
   */
  async sweepDeposit(eoaAddress: `0x${string}`): Promise<SweepResult> {
    this.serviceLogger.info(`Sweeping deposit from ${eoaAddress}`)

    const balance = await this.bridgeManager.getDepositBalance(eoaAddress)
    if (balance === 0n) {
      throw new Error("No balance to sweep")
    }
    this.serviceLogger.info(`  Balance to sweep: ${balance}`)

    const result = await this.bridgeManager.submitSweep(eoaAddress)

    this.serviceLogger.info(`Sweep complete: ${result.txHash}`)
    this.serviceLogger.info(`  Amount swept: ${result.amount}`)
    this.serviceLogger.info(`  Message leaf index: ${result.messageLeafIndex}`)
    console.log(`[sweep] L1 message key (DepositToAztec.key): ${result.messageKey}`)
    console.log(`[sweep] Message leaf index: ${result.messageLeafIndex}`)

    return result
  }

  /**
   * Check the token balance of a deposit EOA
   */
  async getDepositBalance(eoaAddress: `0x${string}`): Promise<bigint> {
    return this.bridgeManager.getDepositBalance(eoaAddress)
  }

  /**
   * Check if a deposit EOA is initialized
   */
  async isEOAInitialized(eoaAddress: `0x${string}`): Promise<boolean> {
    return this.bridgeManager.isEOAInitialized(eoaAddress)
  }

  // ===========================================================================
  // L2 Operations (delegated to L2Claimer)
  // ===========================================================================

  /**
   * Claim bridged tokens on L2 (EIP-7702 paylink flow)
   *
   * @param params Claim parameters
   * @param paylink Paylink constructor args
   * @param feePaymentMethod Optional fee payment method
   * @returns Transaction receipt
   */
  async claimOnL2Paylink(
    params: ClaimParams,
    paylink: PaylinkParams,
    feePaymentMethod?: FeePaymentMethod,
  ): Promise<TxReceipt> {
    return this.getL2Claimer().claimPrivatePaylink(params, paylink, feePaymentMethod)
  }

  /**
   * Claim bridged tokens on L2 (public balance)
   *
   * @param params Claim parameters
   * @param feePaymentMethod Optional fee payment method
   * @returns Transaction receipt
   */
  async claimOnL2Public(
    params: ClaimParams,
    feePaymentMethod?: FeePaymentMethod,
  ): Promise<TxReceipt> {
    return this.getL2Claimer().claimPublic(params, feePaymentMethod)
  }

  // ===========================================================================
  // L2→L1 Withdrawal Operations
  // ===========================================================================

  /**
   * Finalize an L2→L1 withdrawal by consuming the outbox message on L1.
   *
   * Call this after a paylink claim() tx has been checkpointed. The relayer
   * waits for the block to be proven, then submits the membership proof to
   * ObsidionTokenPortal.withdraw() to release ERC20 to the L1 recipient.
   *
   * The withdrawal is permissionless (withCaller=false) so the relayer cannot
   * redirect funds — they always go to the specified recipient.
   *
   * @param params.blockNumber - Block number of the claim tx
   * @param params.amount - Amount of tokens to withdraw
   * @param params.recipient - L1 recipient address
   * @returns L1 transaction hash (or "0x" if portal doesn't return one)
   */
  async withdrawFromL1(params: {
    blockNumber: number
    amount: bigint
    recipient: `0x${string}`
  }): Promise<`0x${string}`> {
    if (!this.l1Withdrawer) {
      await this.initializeL1Withdrawer()
    }

    const bridgeAddress = await this.getContractAddress()

    return this.l1Withdrawer!.withdrawToL1({
      blockNumber: params.blockNumber,
      amount: params.amount,
      recipient: params.recipient,
      l2BridgeAddress: bridgeAddress,
    })
  }

  // ===========================================================================
  // Stealth CREATE2 Operations (delegated to SweepManager)
  // ===========================================================================

  /**
   * Get the SweepManager for direct stealth operations
   * @throws Error if factory address is not configured
   */
  getSweepManager(): SweepManager {
    if (!this.sweepManager) {
      throw new Error("SweepManager not configured. Set factoryAddress in config.")
    }
    return this.sweepManager
  }

  /**
   * Process a stealth deposit: deploy via factory (auto-sweep) + claim on L2
   *
   * @param salt The deterministic salt
   * @param recipientHash The stealth recipient hash
   * @param refundAddress The sender's refund address
   * @param recipient The L2 recipient address
   * @param sharedSecret The ECDH shared secret (for stealth claim verification)
   * @param stealthTag The stealth tag
   * @param nonce The deposit nonce
   * @param paylink Paylink params (pass undefined for direct claims)
   * @param paylinkType "l1SendToEmail", "l1TwitterTLS", or "direct"
   * @param feePaymentMethod Optional L2 fee payment
   * @returns Bridge result with sweep and claim details
   */
  async processStealthDeposit(
    salt: `0x${string}`,
    recipientHash: `0x${string}`,
    refundAddress: `0x${string}`,
    recipient: AztecAddress,
    sharedSecret: string,
    stealthTag: string,
    nonce: bigint,
    paylink: PaylinkParams | undefined,
    paylinkType: ContractName | "direct" = "l1SendToEmail",
    feePaymentMethod?: FeePaymentMethod,
  ): Promise<BridgeResult> {
    const sm = this.getSweepManager()

    console.log("\n" + "=".repeat(60))
    console.log("[processStealthDeposit] Starting stealth deposit flow")
    console.log("=".repeat(60))
    console.log(`[processStealthDeposit] recipient:    ${recipient.toString()}`)
    console.log(`[processStealthDeposit] stealthTag:   ${stealthTag}`)
    console.log(`[processStealthDeposit] nonce:        ${nonce}`)
    console.log(`[processStealthDeposit] paylinkType:  ${paylinkType}`)

    // Step 1: Deploy via factory (constructor auto-sweeps to portal)
    console.log("\n[processStealthDeposit] Step 1: Deploying StealthDeposit (auto-sweep)...")
    const sweep = await sm.submitSweep(salt, recipientHash, refundAddress)
    console.log(`[processStealthDeposit] Sweep result:`)
    console.log(`  txHash:           ${sweep.txHash}`)
    console.log(`  depositAddress:   ${sweep.depositAddress}`)
    console.log(`  amount:           ${sweep.amount}`)
    console.log(`  messageLeafIndex: ${sweep.messageLeafIndex}`)

    // Step 2: Claim on L2 using stealth params
    console.log("\n[processStealthDeposit] Step 2: Claiming on L2 (stealth private)...")
    const stealthClaimParams: StealthClaimParams = {
      recipient,
      amount: sweep.amount,
      sharedSecret,
      stealthTag,
      nonce,
      messageLeafIndex: sweep.messageLeafIndex,
    }

    const claimReceipt = paylinkType === "direct" || !paylink
      ? await this.getL2Claimer().claimStealthDirect(
          stealthClaimParams,
          feePaymentMethod,
        )
      : await this.getL2Claimer().claimStealthPaylink(
          stealthClaimParams,
          paylink,
          feePaymentMethod,
        )

    this.serviceLogger.info(`Stealth deposit processed successfully`)
    this.serviceLogger.info(`  L1 sweep tx: ${sweep.txHash}`)
    this.serviceLogger.info(`  L2 claim tx: ${claimReceipt.txHash.toString()}`)

    return {
      sweep: {
        eoaAddress: sweep.depositAddress,
        amount: sweep.amount,
        recipientHash: sweep.recipientHash,
        messageLeafIndex: sweep.messageLeafIndex,
        messageKey: sweep.messageKey,
        txHash: sweep.txHash,
      },
      claimReceipt,
      recipient,
      amount: sweep.amount,
    }
  }

  // ===========================================================================
  // Full Flow Operations (EIP-7702)
  // ===========================================================================

  /**
   * Process a complete deposit: sweep L1 + claim L2
   *
   * Use this after a user has deposited tokens to their deposit EOA.
   * The relayer detects the deposit and executes the full flow.
   *
   * @param eoaAddress The deposit EOA address
   * @param recipient The L2 recipient address
   * @param derivationIndex The EOA derivation index
   * @param claimPrivate Whether to claim to private balance (default: true)
   * @param paylink Paylink constructor args (required when claimPrivate=true)
   * @param feePaymentMethod Optional L2 fee payment method
   * @returns Bridge result with L1 sweep and L2 claim details
   */
  async processDeposit(
    eoaAddress: `0x${string}`,
    recipient: AztecAddress,
    derivationIndex: bigint,
    claimPrivate: boolean = true,
    paylink: PaylinkParams,
    feePaymentMethod?: FeePaymentMethod,
  ): Promise<BridgeResult> {
    console.log("\n" + "=".repeat(60))
    console.log("[processDeposit] Starting full deposit flow")
    console.log("=".repeat(60))
    console.log(`[processDeposit] recipient:        ${recipient.toString()}`)
    console.log(`[processDeposit] eoaAddress:        ${eoaAddress}`)
    console.log(`[processDeposit] derivationIndex:   ${derivationIndex}`)
    console.log(`[processDeposit] claimPrivate:      ${claimPrivate}`)
    console.log(`[processDeposit] paylink.commitment:    ${paylink.commitment}`)
    console.log(`[processDeposit] paylink.fromClaimable: ${paylink.fromClaimable}`)
    console.log(`[processDeposit] paylink.untilClaimable:${paylink.untilClaimable}`)
    console.log(`[processDeposit] paylink.registryAddress:${paylink.registryAddress.toString()}`)
    console.log(`[processDeposit] paylink.senderHash:    ${paylink.senderHash}`)
    console.log(`[processDeposit] paylink.paylinkType:   ${paylink.paylinkType}`)
    console.log(`[processDeposit] tokenAddress set:  ${!!this.tokenAddress}`)
    if (this.tokenAddress) {
      console.log(`[processDeposit] tokenAddress:      ${this.tokenAddress.toString()}`)
    }

    // Step 1: Sweep L1 deposit to portal
    console.log("\n[processDeposit] Step 1: Sweeping L1 deposit...")
    const sweep = await this.sweepDeposit(eoaAddress)
    console.log(`[processDeposit] Sweep result:`)
    console.log(`  txHash:          ${sweep.txHash}`)
    console.log(`  amount:          ${sweep.amount}`)
    console.log(`  messageLeafIndex: ${sweep.messageLeafIndex}`)
    console.log(`  recipientHash:   ${sweep.recipientHash}`)

    // Step 2: Build claim params from sweep result
    const claimParams: ClaimParams = {
      recipient,
      amount: sweep.amount,
      derivationIndex,
      messageLeafIndex: sweep.messageLeafIndex,
      recipientHash: sweep.recipientHash,
      senderHash: paylink.senderHash,
    }
    console.log(`\n[processDeposit] Step 2: Claim params built`)

    // Step 3: Claim on L2
    console.log(
      `[processDeposit] Step 3: Claiming on L2 (${claimPrivate ? "private" : "public"})...`,
    )
    const claimReceipt = claimPrivate
      ? await this.claimOnL2Paylink(claimParams, paylink, feePaymentMethod)
      : await this.claimOnL2Public(claimParams, feePaymentMethod)

    this.serviceLogger.info(`Deposit processed successfully`)
    this.serviceLogger.info(`  L1 sweep tx: ${sweep.txHash}`)
    this.serviceLogger.info(`  L2 claim tx: ${claimReceipt.txHash.toString()}`)

    return {
      sweep,
      claimReceipt,
      recipient,
      amount: sweep.amount,
    }
  }

  /**
   * Complete setup for a new user and register them for future deposits
   *
   * @param secretKey The user's Aztec secret key
   * @param recipient The L2 recipient address
   * @param derivationIndex The EOA derivation index
   * @returns User registration with deposit EOA details
   */
  async registerUser(
    secretKey: Fr,
    recipient: AztecAddress,
    derivationIndex: number,
  ): Promise<UserRegistration & { setupResult: SetupResult }> {
    this.serviceLogger.info(`Registering user ${recipient.toString()}`)

    // Create signatures (would normally be done client-side)
    const signatures = await this.createSetupSignatures(secretKey, recipient, derivationIndex)

    // Submit setup tx (only recipientHash goes on-chain, not raw recipient)
    const setupResult = await this.setupDepositEOA(signatures)

    return {
      recipient,
      depositEOA: setupResult.eoaAddress,
      derivationIndex: BigInt(derivationIndex),
      setupResult,
    }
  }
}
