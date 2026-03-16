import { SendInteractionOptions, toSendOptions } from "@aztec/aztec.js/contracts"
import { Account, AuthWitnessProvider, ChainInfo } from "@aztec/aztec.js/account"
import { GasSettings } from "@aztec/stdlib/gas"
import {
  ObsidionAccountEntrypoint,
  ObsidionEntrypointOptions,
  SetupParams,
} from "./ObsidionAccountEntrypoint.js"
import { Fq, Fr } from "@aztec/aztec.js/fields"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { CompleteAddress, NodeInfo } from "@aztec/stdlib/contract"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { TxExecutionRequest, TxReceipt } from "@aztec/stdlib/tx"
import { ObsidionWallet } from "../_ObsidionWallet.js"
import { ObsidionAuthenticatorInterface } from "../authenticators/interfaces.js"
import { ObsidionAccountContractManager } from "./ObsidionAccountContractManager.js"
import {
  CallIntent,
  computeAuthWitMessageHash,
  IntentInnerHash,
} from "@aztec/aztec.js/authorization"
import { FieldsOf } from "@aztec/foundation/types"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { ExecutionPayload, mergeExecutionPayloads } from "@aztec/stdlib/tx"
import { AccountTransactionResult, MODULE_ID } from "../../utils/types.js"
import { MethodOptions, ServiceBase } from "../../services/ServiceBase.js"

export enum LazyModeStatus {
  UN_INITIALIZED = 0,
  INITIALIZED = 1,
  NULLIFIED = 2,
}

/**
 * Implements {@link Account} with the encryption private key.
 * Equivalent to AccountWithSecretKey class.
 *
 * Extends ServiceBase for access to:
 * - Event emission (emitInit, emitProveAndSend, emitMining, emitSuccess, emitFailed)
 * - Transaction profiling (profilePayload)
 * - sendAndWaitPayload helper for switchAuthenticator
 *
 * Simplified after nuke-lazy refactor:
 * - isSetup determined by getIsInitializedCached()
 * - No ValidationMode, authenticator just stores pubkeyIndex
 *
 * @param wallet - The ObsidionWallet instance
 * @param completeAddress - The complete address of the account
 * @param manager - The ObsidionAccountContractManager instance
 * @param authenticator - The initial authenticator interface
 * @param nodeInfo - The node information containing chain ID and rollup version
 */
export class ObsidionAccount extends ServiceBase implements Account {
  private entrypoint: ObsidionAccountEntrypoint
  private currentAuthenticator: ObsidionAuthenticatorInterface
  private chainId: Fr
  private version: Fr

  /**
   * Cache for isInitialized status.
   * null = not yet queried
   * true/false = cached result
   *
   * This is set after first query and updated to true after successful setup tx.
   */
  private isInitializedCache: boolean | null = null

  constructor(
    wallet: ObsidionWallet,
    private completeAddress: CompleteAddress,
    private manager: ObsidionAccountContractManager,
    authenticator: ObsidionAuthenticatorInterface,
    nodeInfo: Pick<NodeInfo, "l1ChainId" | "rollupVersion">,
  ) {
    super(wallet)
    this.chainId = new Fr(nodeInfo.l1ChainId)
    this.version = new Fr(nodeInfo.rollupVersion)
    this.currentAuthenticator = authenticator

    this.entrypoint = new ObsidionAccountEntrypoint(
      completeAddress.address,
      this.currentAuthenticator,
      nodeInfo.l1ChainId,
      nodeInfo.rollupVersion,
    )
  }

  getChainId(): Fr {
    return this.chainId
  }

  getVersion(): Fr {
    return this.version
  }

  async getEncryptionSecret(): Promise<Fq> {
    return await this.manager.getEncryptionSecret()
  }

  /** Returns the complete address of the account that implements this wallet. */
  public getCompleteAddress() {
    return this.completeAddress
  }

  /** Returns the address of the account that implements this wallet. */
  public getAddress() {
    return this.completeAddress.address
  }

  wrapExecutionPayload(exec: ExecutionPayload, options?: any): Promise<ExecutionPayload> {
    return this.entrypoint.wrapExecutionPayload(exec, options)
  }

  /**
   * Get isInitialized with caching.
   * First call queries on-chain, subsequent calls use cache.
   */
  public async getIsInitializedCached(): Promise<boolean> {
    if (this.isInitializedCache === null || this.isInitializedCache === false) {
      this.isInitializedCache = await this.getIsInitialized()
    }
    return this.isInitializedCache
  }

  public createTxExecutionRequest(
    exec: ExecutionPayload,
    gasSettings: GasSettings,
    chainInfo: ChainInfo, // TODO: i dont want this here
    options: ObsidionEntrypointOptions,
  ): Promise<TxExecutionRequest> {
    return (async () => {
      // Make sure that account contract is registered
      await this.manager.ensureContractRegistered()

      // Determine isSetup from cache (or query if first time)
      const isInitialized = await this.getIsInitializedCached()
      const isSetup = !isInitialized

      // Build setupParams if this is a setup tx
      let setupParams: SetupParams | undefined
      if (isSetup) {
        const [pubkeyX, pubkeyY] = await this.currentAuthenticator.getPubkeys()
        setupParams = {
          authenticatorAddress: this.currentAuthenticator.getAddress(),
          pubkeyX,
          pubkeyY,
        }
      }

      // Create the tx request with isSetup and setupParams in options
      return this.entrypoint.createTxExecutionRequest(exec, gasSettings, chainInfo, {
        ...options,
        isSetup,
        setupParams,
      })
    })()
  }

  /**
   * Computes an authentication witness from either a message hash or an intent.
   *
   * If a message hash is provided, it will create a witness for the hash directly.
   * Otherwise, it will compute the message hash using the intent, along with the
   * chain id and the version values provided by the wallet.
   *
   * @param messageHashOrIntent - The message hash of the intent to approve
   * @returns The authentication witness
   */
  async createAuthWit(
    messageHashOrIntent: Fr | Buffer | CallIntent | IntentInnerHash,
  ): Promise<AuthWitness> {
    let messageHash: Fr
    if (Buffer.isBuffer(messageHashOrIntent)) {
      messageHash = Fr.fromBuffer(messageHashOrIntent)
    } else if (messageHashOrIntent instanceof Fr) {
      messageHash = messageHashOrIntent
    } else {
      messageHash = await this.getMessageHash(messageHashOrIntent)
    }

    return this.currentAuthenticator.createAuthWit(messageHash)
  }

  /**
   * Returns the message hash for the given intent
   *
   * @param intent - A tuple of (consumer and inner hash) or (caller and action)
   * @returns The message hash
   */
  private getMessageHash(intent: IntentInnerHash | CallIntent): Promise<Fr> {
    const chainId = this.getChainId()
    const version = this.getVersion()
    return computeAuthWitMessageHash(intent, { chainId, version })
  }

  public getAuthType() {
    return this.currentAuthenticator.getAuthType()
  }

  public getAuthenticator(): ObsidionAuthenticatorInterface {
    return this.currentAuthenticator
  }

  public setAuthenticator(authenticator: ObsidionAuthenticatorInterface): void {
    this.currentAuthenticator = authenticator
    this.entrypoint.setAuthenticator(authenticator)
  }

  /**
   * Switch to a different authenticator.
   *
   * Uses ServiceBase.sendAndWaitPayload for proper event emission and profiling.
   *
   * Simplified after nuke-lazy refactor:
   * - Checks isInitialized via cached query
   * - If not initialized: sets pubkeyIndex to 0 (first tx will use setup entrypoint)
   * - If initialized: queries for pubkey index, executes enable/install if needed
   *
   * @param authenticator - The new authenticator to switch to
   * @param options - Method options including sendOptions and profile flag
   * @returns AccountTransactionResult if a setup transaction was executed, undefined otherwise
   */
  public async switchAuthenticator(
    authenticator: ObsidionAuthenticatorInterface,
    options?: MethodOptions,
  ): Promise<AccountTransactionResult | undefined> {
    this.emitInit()

    // Check if account is initialized (uses cache)
    const isInitialized = await this.getIsInitializedCached()
    console.log("switchAuthenticator - isInitialized:", isInitialized)

    if (!isInitialized) {
      // First tx: pubkeyIndex = 0 (setup entrypoint will handle install)
      console.log("switchAuthenticator - Not initialized, setting pubkeyIndex to 0")
      authenticator.setPubkeyIndex(0n)
      this.setAuthenticator(authenticator)
      return undefined
    }

    // Account is initialized - check if this authenticator is set up
    console.log("switchAuthenticator - Initialized, checking authenticator state...")

    // Get the authenticator service for this auth type
    const authService = this.wallet.getAuthenticatorService(authenticator.getAuthType())
    if (!authService) {
      throw new Error(
        `No authenticator service registered for auth type ${authenticator.getAuthType()}. ` +
          `Register it with wallet.registerAuthenticatorService() first.`,
      )
    }

    // Query if authenticator is enabled
    const moduleEnabled = await this.getModuleStatus(authenticator.getAddress())
    const needsEnableModule = moduleEnabled === false

    // Get pubkeys for this authenticator
    const [pubkeyX, pubkeyY] = await authenticator.getPubkeys()

    // Check if this specific pubkey is already installed
    const existingPubkeyIndex = await authService.getPubkeyIndex(
      this.getAddress(),
      pubkeyX,
      pubkeyY,
      authenticator.getAddress(),
    )

    let pubkeyIndex: bigint
    let needsInstallPubkey: boolean

    if (existingPubkeyIndex !== undefined) {
      // Pubkey already installed, use existing index
      pubkeyIndex = existingPubkeyIndex
      needsInstallPubkey = false
    } else {
      // Pubkey not installed, get next available index
      pubkeyIndex = await authService.getLatestPubkeyIndex(
        this.getAddress(),
        authenticator.getAddress(),
      )
      needsInstallPubkey = true
    }

    // If no tx needed, just set the authenticator and return
    if (!needsEnableModule && !needsInstallPubkey) {
      authenticator.setPubkeyIndex(pubkeyIndex)
      this.setAuthenticator(authenticator)
      return undefined
    }

    // Execute setup tx (enable authenticator and/or install pubkey)
    console.log("switchAuthenticator - Need to enable/install, executing setup tx...")
    const setupPayload = await this.createEnableInstallPayload(
      authenticator,
      needsEnableModule,
      needsInstallPubkey,
      pubkeyIndex,
    )

    if (!setupPayload) {
      authenticator.setPubkeyIndex(pubkeyIndex)
      this.setAuthenticator(authenticator)
      return undefined
    }

    // Get fee payment method from options or use default
    const sendOptions =
      options?.sendOptions ?? (await this.wallet.getDefaultSendOptions(this.getAddress()))

    if (!sendOptions.fee?.paymentMethod) {
      throw new Error("No fee payment method found")
    }

    // Store references for closure
    const feePaymentMethod = sendOptions.fee.paymentMethod

    return this.sendAndWaitPayload(
      async () => await this.sendPayload(setupPayload, feePaymentMethod),
      (receipt) => {
        // Set the pubkey index and authenticator after successful tx
        authenticator.setPubkeyIndex(pubkeyIndex)
        this.setAuthenticator(authenticator)
        return { txHash: receipt.txHash.toString() }
      },
      {
        profile: options?.profile,
        payloadForProfile: setupPayload,
        profileFrom: this.getAddress(),
        profileLabel: "switch-authenticator",
      },
    )
  }

  /**
   * Create payload to enable authenticator and/or install pubkey.
   * Used when switching to a new authenticator on an already-initialized account.
   */
  private async createEnableInstallPayload(
    authenticator: ObsidionAuthenticatorInterface,
    needsEnableModule: boolean,
    needsInstallPubkey: boolean,
    pubkeyIndex: bigint,
  ): Promise<ExecutionPayload | undefined> {
    const calls: ExecutionPayload[] = []

    // Enable authenticator if needed
    if (needsEnableModule) {
      console.log("Setup: Adding enable_module call")
      const enablePayload = await this.getEnableModuleCall(
        authenticator.getAddress(),
        MODULE_ID.AUTH,
      )
      calls.push(enablePayload)
    }

    // Install pubkey if needed
    if (needsInstallPubkey) {
      console.log("Setup: Adding install call for pubkey index", pubkeyIndex.toString())

      const authService = this.wallet.getAuthenticatorService(authenticator.getAuthType())
      if (!authService) {
        throw new Error(
          `No authenticator service registered for auth type ${authenticator.getAuthType()}`,
        )
      }

      const [pubkeyX, pubkeyY] = await authenticator.getPubkeys()
      const installCall = await authService.getInstallCall(
        pubkeyX,
        pubkeyY,
        pubkeyIndex,
        authenticator.getAddress(),
      )
      calls.push(installCall)
    }

    if (calls.length > 0) {
      return mergeExecutionPayloads(calls)
    }

    return undefined
  }

  /**
   * Send an ExecutionPayload and return the SentTx without waiting.
   * Use this with ServiceBase.sendAndWaitPayload() for proper event emission.
   *
   * @param payload - The execution payload to send
   * @param feePaymentMethod - The fee payment method
   * @returns Object containing the SentTx and txHash
   */
  public async sendPayload(
    payload: ExecutionPayload,
    feePaymentMethod: FeePaymentMethod,
  ): Promise<FieldsOf<TxReceipt>> {
    const feeExecutionPayload = await feePaymentMethod.getExecutionPayload()
    const finalPayload = mergeExecutionPayloads([feeExecutionPayload, payload])

    return this.wallet.sendTx(
      finalPayload,
      toSendOptions({
        from: this.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      }),
    )
  }

  /**
   * Send an ExecutionPayload and wait for completion.
   * @deprecated Use sendPayload() with ServiceBase.sendAndWaitPayload() for proper event emission.
   */
  public async sendTxWithFee(
    payload: ExecutionPayload,
    feePaymentMethod: FeePaymentMethod | undefined,
  ): Promise<FieldsOf<TxReceipt>> {
    if (!feePaymentMethod) {
      throw new Error("No fee payment method found")
    }

    return this.sendPayload(payload, feePaymentMethod)
  }

  public async getEnableModuleCall(
    authenticatorAddress: AztecAddress,
    moduleId: number,
  ): Promise<ExecutionPayload> {
    const obsidionAccountContract = await this.manager.getObsidionAccountContract(this.wallet)

    // TODO: validate module id by calling the module contract?
    return await obsidionAccountContract.methods
      .enable_module(authenticatorAddress, moduleId)
      .request()
  }

  /**
   * Get the status of an authenticator.
   * @param authenticatorAddress - The authenticator module address to check
   * @returns true if module is enabled, false if not enabled, undefined if error
   */
  public async getModuleStatus(moduleAddress?: AztecAddress): Promise<boolean | undefined> {
    moduleAddress = moduleAddress ?? this.currentAuthenticator.getAddress()
    try {
      const contract = await this.manager.getObsidionAccountContract(this.wallet)
      return await contract.methods.get_module_status(moduleAddress).simulate({
        from: this.getAddress(),
      })
    } catch (error) {
      console.error("Error getting authenticator status:", error)
      return undefined
    }
  }

  /**
   * Check if the account has been initialized.
   * @returns true if account has been initialized via entrypoint_setup
   */
  public async getIsInitialized(): Promise<boolean> {
    try {
      const contract = await this.manager.getObsidionAccountContract(this.wallet)
      return await contract.methods.get_is_account_initialized().simulate({
        from: this.getAddress(),
      })
    } catch (error) {
      console.error("Error getting initialization status:", error)
      return false
    }
  }
}
