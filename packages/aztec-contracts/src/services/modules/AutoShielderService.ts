import { BaseAccount } from "@aztec/aztec.js/account"
import { DeployOptions } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ExecutionPayload, mergeExecutionPayloads } from "@aztec/stdlib/tx"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { ContractService, DEFAULT_CONTRACTS } from "../contractService/index.js"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import { AutoShielderContract } from "../../artifacts/AutoShielder.js"
import type { ObsidionAccount } from "../../obsidion/ObsidionAccount.js"
import { MODULE_ID } from "../../utils/types.js"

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
 * 2. Admin calls execute_auto_shield(account, token, amount) to shield tokens
 * 3. Module creates commitment + delegates public transfer to account
 * 4. Account receives private tokens
 *
 * This service is safe to share across multiple accounts.
 */
export class AutoShielderService {
  private contractService: ContractService = ContractService.getInstance()
  private moduleAddress: AztecAddress | undefined
  private moduleContract: AutoShielderContract | undefined

  constructor(
    private wallet: ObsidionWallet,
    private deployer: BaseAccount,
    moduleAddress?: AztecAddress,
  ) {
    this.moduleAddress = moduleAddress
  }

  /**
   * Deploy a new AutoShielder module instance.
   *
   * @param admin - Address that can execute auto-shield operations
   * @param options - Deployment options (fee payment, etc.)
   * @returns Deployed AutoShielder contract instance
   */
  async deployModule(admin: AztecAddress, options?: DeployOptions): Promise<AutoShielderContract> {
    const sendOpts =
      options ?? (await this.wallet.getDefaultPaymentOptions(this.deployer.getAddress(), true))

    const artifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.autoShielder,
    )

    const contract = (
      await AutoShielderContract.deploy(this.wallet, artifact, admin).send(sendOpts).wait()
    ).contract

    await this.contractService.setContractAddress(DEFAULT_CONTRACTS.autoShielder, contract.address)

    this.moduleAddress = contract.address
    this.moduleContract = contract
    return contract
  }

  /**
   * Get the module address.
   *
   * @throws Error if module address not set (call deployModule first)
   */
  async getModuleAddress(): Promise<AztecAddress> {
    if (!this.moduleAddress) {
      throw new Error("AutoShielderService: module address not set (deployModule first)")
    }

    const contract = await this.contractService.getContract(
      DEFAULT_CONTRACTS.autoShielder,
      this.wallet,
    )
    if (!contract.address) {
      throw new Error("Failed to get AutoShielderContract address")
    }

    this.moduleAddress = contract.address
    return this.moduleAddress
  }

  /**
   * Get the module contract instance (lazy loaded).
   */
  async getModuleContract(): Promise<AutoShielderContract> {
    if (this.moduleContract) return this.moduleContract

    this.moduleContract = (await this.contractService.getContract(
      DEFAULT_CONTRACTS.autoShielder,
      this.wallet,
    )) as AutoShielderContract

    if (!this.moduleContract) {
      throw new Error("Failed to get AutoShielderContract")
    }
    return this.moduleContract
  }

  /**
   * Compute the storage key for a (module, account, token) tuple.
   * This matches the contract's compute_key function.
   *
   * @param account - Account address
   * @param token - Token contract address
   * @returns Storage key as Fr
   */
  async computeKey(account: AztecAddress, token: AztecAddress): Promise<Fr> {
    const moduleAddress = await this.getModuleAddress()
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
    const mod = await this.getModuleContract()
    const key = await this.computeKey(account, token)
    // is_nullified returns true if enabled (confusingly named in contract)
    const isEnabled = await mod.methods.is_nullified(key).simulate({ from: account })
    return isEnabled
  }

  /**
   * Get the admin address for this module.
   *
   * @returns Admin address
   */
  async getAdmin(): Promise<AztecAddress> {
    const mod = await this.getModuleContract()
    return await mod.methods.get_admin().simulate({ from: this.deployer.getAddress() })
  }

  /**
   * Build an ExecutionPayload for installing auto-shield for a token.
   * The user calls this to enable auto-shielding for a specific token.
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
   *
   * This handles:
   * 1. Enable the AutoShielder module as a delegator on the account (if not enabled)
   * 2. Install auto-shield for the specified token
   *
   * @param account - The account to setup auto-shield for
   * @param token - The token to enable auto-shielding for
   * @returns ExecutionPayload containing all necessary calls
   */
  async buildSetupPayload(
    account: ObsidionAccount,
    token: AztecAddress,
  ): Promise<ExecutionPayload | undefined> {
    const payloads: ExecutionPayload[] = []
    const moduleAddress = await this.getModuleAddress()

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
   * This shields tokens from an account's public balance to their private balance.
   *
   * IMPORTANT: Only the admin can call this.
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
