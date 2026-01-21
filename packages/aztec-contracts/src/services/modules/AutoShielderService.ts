import { BaseAccount, Account } from "@aztec/aztec.js/account"
import { DeployOptions, SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ExecutionPayload, mergeExecutionPayloads } from "@aztec/stdlib/tx"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { DEFAULT_CONTRACTS } from "../contractService/index.js"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import { AutoShielderContract } from "../../artifacts/AutoShielder.js"
import type { ObsidionAccount } from "../../obsidion/index.js"
import { MODULE_ID, AutoShieldTransactionResult } from "../../utils/types.js"
import { TESTNET_TIMEOUT } from "../../utils/constants.js"
import { MethodOptions, ServiceContractBase } from "../ServiceBase.js"

/**
 * Domain separator for token shielder key computation.
 * Must match the contract constant TOKEN_SHIELDER_KEY_DOMAIN_SEPARATOR.
 */
const TOKEN_SHIELDER_KEY_DOMAIN_SEPARATOR = 0x6c513c0a // keccak256("AutoShielder")[0:4]

/**
 * Service for interacting with the AutoShielder module contract.
 *
 * The AutoShielder module enables admin-triggered shielding of public tokens
 * to private balances for accounts that have installed the module for specific tokens.
 *
 * Flow:
 * 1. User calls install(token) to enable auto-shielding for a token
 * 2. Admin calls executeAutoShield(account, token, amount) to shield tokens
 * 3. Module creates commitment + delegates public transfer to account
 * 4. Account receives private tokens
 *
 * This service provides both:
 * - Execution methods (install, setup, uninstall, executeAutoShield) for direct use
 * - Payload builder methods (getInstallCall, etc.) for advanced composition
 *
 * This service is safe to share across multiple accounts.
 */
export class AutoShielderService extends ServiceContractBase {
  private deployer: BaseAccount

  constructor(wallet: ObsidionWallet, deployer: BaseAccount, moduleAddress?: AztecAddress) {
    super(DEFAULT_CONTRACTS.autoShielder, wallet, moduleAddress)
    this.deployer = deployer
  }

  private async getModuleContract(): Promise<AutoShielderContract> {
    return (await this.getContract()) as AutoShielderContract
  }

  // ============================================================================
  // Deployment
  // ============================================================================

  /**
   * Deploy a new AutoShielder module instance.
   *
   * @param admin - Address that can execute auto-shield operations
   * @param options - Deployment options (fee payment, etc.)
   * @returns Deployed AutoShielder contract instance
   */
  async deployModule(admin: AztecAddress, options?: DeployOptions): Promise<AutoShielderContract> {
    const deployed = await this.deployContract(this.deployer, [admin], options)
    return deployed as AutoShielderContract
  }

  // ============================================================================
  // Query Methods
  // ============================================================================

  /**
   * Compute the storage key for a (module, account, token) tuple.
   * This matches the contract's compute_key function.
   *
   * @param account - Account address
   * @param token - Token contract address
   * @returns Storage key as Fr
   */
  async computeKey(account: AztecAddress, token: AztecAddress): Promise<Fr> {
    const moduleAddress = await this.getContractAddress()
    return await poseidon2HashWithSeparator(
      [
        moduleAddress.toField().toBigInt(),
        account.toField().toBigInt(),
        token.toField().toBigInt(),
      ],
      TOKEN_SHIELDER_KEY_DOMAIN_SEPARATOR,
    )
  }

  /**
   * Check if auto-shield is enabled for a specific account and token.
   *
   * @param account - Account address
   * @param token - Token contract address
   * @returns True if auto-shield is enabled
   */
  async isTokenShieldEnabled(account: AztecAddress, token: AztecAddress): Promise<boolean> {
    const key = await this.computeKey(account, token)
    const mod = await this.getModuleContract()
    try {
      const call = await mod.methods.is_nullified(key).getFunctionCall()
      const rawResult = await this.wallet.simulatePublicCalls([call])
      // is_nullified returns true if enabled (confusingly named in contract)
      return rawResult[0]?.[0]?.toBigInt() !== 0n
    } catch (error) {
      console.log("simulatePublicCalls failed, falling back:", error)
      const isEnabled = await mod.methods.is_nullified(key).simulate({ from: account })
      return isEnabled
    }
  }

  /**
   * Get the admin address for this module.
   *
   * @returns Admin address
   */
  async getAdmin(): Promise<AztecAddress> {
    const mod = await this.getModuleContract()
    try {
      const call = await mod.methods.get_admin().getFunctionCall()
      const rawResult = await this.wallet.simulatePublicCalls([call])
      const adminField = rawResult[0]?.[0]
      if (!adminField) throw new Error("Failed to get admin")
      return AztecAddress.fromField(adminField)
    } catch (error) {
      console.log("simulatePublicCalls failed, falling back:", error)
      return await mod.methods.get_admin().simulate({ from: this.deployer.getAddress() })
    }
  }

  // ============================================================================
  // Execution Methods (User-facing with full ServiceBase support)
  // ============================================================================

  /**
   * Install auto-shield for a specific token.
   * Called by the user to enable auto-shielding for a token.
   *
   * Emits status events and supports profiling.
   *
   * @param account - The account to install auto-shield for
   * @param token - Token contract address to enable
   * @param options - Method options (sendOptions, profile)
   * @returns Transaction result with txPromise and txHash
   */
  async install(
    account: Account,
    token: AztecAddress,
    options?: MethodOptions,
  ): Promise<AutoShieldTransactionResult> {
    this.emitInit()

    const sendOptions =
      options?.sendOptions ?? (await this.wallet.getDefaultSendOptions(account.getAddress()))

    const initFn = async () => {
      const mod = await this.getModuleContract()
      const interaction = mod.methods.install(token)
      return { interaction }
    }

    const buildResult = ({ txHash }: { txHash: string }) => ({ txHash })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
    })
  }

  /**
   * Full setup: enable AutoShielder module + install for token.
   * Called by the user to set up auto-shielding for a token from scratch.
   *
   * This handles:
   * 1. Enable the AutoShielder module as a delegator on the account (if not enabled)
   * 2. Install auto-shield for the specified token
   *
   * Emits status events and supports profiling.
   *
   * @param account - The ObsidionAccount to setup auto-shield for
   * @param token - The token to enable auto-shielding for
   * @param options - Method options (sendOptions, profile)
   * @returns Transaction result
   */
  async setup(
    account: ObsidionAccount,
    token: AztecAddress,
    options?: MethodOptions,
  ): Promise<AutoShieldTransactionResult> {
    this.emitInit()

    const setupPayload = await this.buildSetupPayload(account, token)
    if (!setupPayload) {
      throw new Error("Setup payload is empty - auto-shield may already be configured")
    }

    const sendOptions =
      options?.sendOptions ?? (await this.wallet.getDefaultSendOptions(account.getAddress()))

    const feePaymentMethod = sendOptions.fee?.paymentMethod
    if (!feePaymentMethod) {
      throw new Error("Fee payment method is required for setup")
    }

    return this.sendAndWaitPayload(
      async () => account.sendPayload(setupPayload, feePaymentMethod),
      ({ txHash }) => ({ txHash }),
      {
        profile: options?.profile,
        payloadForProfile: setupPayload,
        profileFrom: account.getAddress(),
        profileLabel: "auto-shield-setup"
      }
    )
  }

  /**
   * Uninstall auto-shield for a specific token.
   * Called by the user to disable auto-shielding.
   *
   * Emits status events and supports profiling.
   *
   * @param account - The account to uninstall auto-shield for
   * @param token - Token contract address to disable
   * @param options - Method options (sendOptions, profile)
   * @returns Transaction result with txPromise and txHash
   */
  async uninstall(
    account: Account,
    token: AztecAddress,
    options?: MethodOptions,
  ): Promise<AutoShieldTransactionResult> {
    this.emitInit()

    const sendOptions =
      options?.sendOptions ?? (await this.wallet.getDefaultSendOptions(account.getAddress()))

    const initFn = async () => {
      const key = await this.computeKey(account.getAddress(), token)
      const mod = await this.getModuleContract()
      const interaction = mod.methods.uninstall(key)
      return { interaction }
    }

    const buildResult = ({ txHash }: { txHash: string }) => ({ txHash })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
    })
  }

  // ============================================================================
  // Execution Methods (Admin - no emitters, just profiling)
  // ============================================================================

  /**
   * Execute auto-shield for a user account.
   * Called by admin only - shields tokens from public to private balance.
   *
   * This is an admin/backend method so it doesn't emit status events,
   * but supports profiling for performance analysis.
   *
   * @param targetAccount - The account to shield tokens for
   * @param token - The token contract address
   * @param amount - The amount to shield (in token units)
   * @param options - Method options (sendOptions, profile)
   * @returns Transaction hash
   */
  async executeAutoShield(
    targetAccount: AztecAddress,
    token: AztecAddress,
    amount: bigint,
    options?: MethodOptions,
  ): Promise<{ txHash: string }> {
    const mod = await this.getModuleContract()
    const interaction = mod.methods.execute_auto_shield(targetAccount, token, amount)

    const sendOptions: SendInteractionOptions =
      options?.sendOptions ?? (await this.wallet.getDefaultSendOptions(this.deployer.getAddress()))

    // Profile if requested (admin method - no emitters needed)
    if (options?.profile) {
      await this.profileInteraction(interaction, { from: this.deployer.getAddress() })
    }

    // Simple send and wait - no status events for admin methods
    const tx = interaction.send(sendOptions)
    const txHash = (await tx.getTxHash()).toString()
    await tx.wait({ timeout: TESTNET_TIMEOUT })

    return { txHash }
  }

  // ============================================================================
  // Payload Builder Methods (for advanced composition)
  // ============================================================================

  /**
   * Build an ExecutionPayload for installing auto-shield for a token.
   * Use this for composing multiple calls into a single transaction.
   *
   * @param token - Token contract address to enable
   * @returns ExecutionPayload for install call
   */
  async getInstallCall(token: AztecAddress): Promise<ExecutionPayload> {
    const mod = await this.getModuleContract()
    return await mod.methods.install(token).request()
  }

  /**
   * Build an ExecutionPayload for uninstalling auto-shield.
   * Use this for composing multiple calls into a single transaction.
   *
   * @param key - The storage key (computed from account + token)
   * @returns ExecutionPayload for uninstall call
   */
  async getUninstallCall(key: Fr): Promise<ExecutionPayload> {
    const mod = await this.getModuleContract()
    return await mod.methods.uninstall(key).request()
  }

  /**
   * Build a combined setup payload for enabling the AutoShielder module on an account
   * and installing auto-shield for a specific token.
   * Use this for advanced cases where you need to compose with other calls.
   *
   * This handles:
   * 1. Enable the AutoShielder module as a delegator on the account (if not enabled)
   * 2. Install auto-shield for the specified token
   *
   * @param account - The account to setup auto-shield for
   * @param token - The token to enable auto-shielding for
   * @returns ExecutionPayload containing all necessary calls, or undefined if nothing to do
   */
  async buildSetupPayload(
    account: ObsidionAccount,
    token: AztecAddress,
  ): Promise<ExecutionPayload | undefined> {
    const payloads: ExecutionPayload[] = []
    const moduleAddress = await this.getContractAddress()

    // 1. Check if AutoShielder module is enabled as delegator
    let isModuleEnabled = false
    try {
      isModuleEnabled = (await account.getModuleStatus(moduleAddress)) === true
    } catch {
      // If simulation fails (e.g., account not deployed), assume not enabled
      isModuleEnabled = false
    }

    if (!isModuleEnabled) {
      console.log("buildSetupPayload: AutoShielder module not enabled, adding enable call")
      const enablePayload = await account.getEnableModuleCall(moduleAddress, MODULE_ID.DELEGATE)
      payloads.push(enablePayload)
    }

    // 2. Add install call for the token
    console.log("buildSetupPayload: Adding install auto-shield call for token")
    const installPayload = await this.getInstallCall(token)
    payloads.push(installPayload)

    if (payloads.length > 0) {
      return mergeExecutionPayloads(payloads)
    }

    return undefined
  }

  /**
   * Build an ExecutionPayload for the admin to execute auto-shield.
   * Use this for composing with other admin calls.
   *
   * @param account - The account to shield tokens for
   * @param token - The token contract address
   * @param amount - The amount to shield (in token units)
   * @returns ExecutionPayload for execute_auto_shield call
   */
  async getExecuteAutoShieldCall(
    account: AztecAddress,
    token: AztecAddress,
    amount: bigint,
  ): Promise<ExecutionPayload> {
    const mod = await this.getModuleContract()
    return await mod.methods.execute_auto_shield(account, token, amount).request()
  }
}
