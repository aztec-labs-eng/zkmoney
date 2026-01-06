import { SendInteractionOptions, SentTx, toSendOptions } from "@aztec/aztec.js/contracts"
import { Account } from "@aztec/aztec.js/account"
import { computeAddressSecret, deriveMasterIncomingViewingSecretKey } from "@aztec/stdlib/keys"
import { GasSettings } from "@aztec/stdlib/gas"
import {
  ObsidionAccountEntrypoint,
  ObsidionEntrypointOptions,
  SetupParams,
} from "./ObsidionAccountEntrypoint.js"
import { Fr } from "@aztec/aztec.js/fields"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { CompleteAddress, NodeInfo } from "@aztec/stdlib/contract"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { TxExecutionRequest, TxHash, TxReceipt } from "@aztec/stdlib/tx"
import { ObsidionWallet } from "./ObsidionWallet.js"
import { ObsidionAuthenticatorInterface } from "./authenticators/interfaces.js"
import { ObsidionAccountContractManager } from "./ObsidionAccountContractManager.js"
import {
  CallIntent,
  computeAuthWitMessageHash,
  IntentInnerHash,
} from "@aztec/aztec.js/authorization"
import { FieldsOf } from "@aztec/foundation/types"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { ExecutionPayload, mergeExecutionPayloads } from "@aztec/stdlib/tx"

/**
 * Authenticator status enum.
 * After abandon-disable refactor: only DISABLED and ENABLED.
 * Disabling is not supported - users must migrate accounts if compromised.
 */
export enum AuthenticatorStatus {
  DISABLED = 0,
  ENABLED = 1,
  // NOTE: NULLIFIED status has been removed.
  // Disabling is not supported due to the "devil's proof" problem in private state.
  // See private-state-security-analysis.md for details.
}

export enum AuthenticatorStatus {
  DISABLED = 0,
  ENABLED = 1,
  NULLIFIED = 2,
}

export enum LazyModeStatus {
  UN_INITIALIZED = 0,
  INITIALIZED = 1,
  NULLIFIED = 2,
}

/**
 * Implements {@link Account} with the encryption private key.
 * Equivalent to AccountWithSecretKey class.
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
export class ObsidionAccount implements Account {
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
    private wallet: ObsidionWallet,
    private completeAddress: CompleteAddress,
    private manager: ObsidionAccountContractManager,
    authenticator: ObsidionAuthenticatorInterface,
    nodeInfo: Pick<NodeInfo, "l1ChainId" | "rollupVersion">,
  ) {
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

  /** Returns the complete address of the account that implements this wallet. */
  public getCompleteAddress() {
    return this.completeAddress
  }

  /** Returns the address of the account that implements this wallet. */
  public getAddress() {
    return this.completeAddress.address
  }

  /** Returns the encryption private key associated with this account. */
  public getSecretKey() {
    return this.manager.getSecretKey()
  }

  public getSalt() {
    return this.manager.getSalt()
  }

  /** Returns the encryption secret, the secret of the encryption point—the point that others use to encrypt messages to this account
   * note - this ensures that the address secret always corresponds to an address point with y being positive
   * dev - this is also referred to as the address secret, which decrypts payloads encrypted to an address point
   */
  public async getEncryptionSecret() {
    return computeAddressSecret(
      await this.getCompleteAddress().getPreaddress(),
      deriveMasterIncomingViewingSecretKey(this.getSecretKey()),
    )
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
        const pubkeys = await this.currentAuthenticator.getPubkeys()
        setupParams = {
          authenticatorAddress: this.currentAuthenticator.getAddress(),
          pubkeyX: pubkeys.subarray(0, 32),
          pubkeyY: pubkeys.subarray(32, 64),
        }
      }

      // Create the tx request with isSetup and setupParams in options
      return this.entrypoint.createTxExecutionRequest(exec, gasSettings, {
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
   * Simplified after nuke-lazy refactor:
   * - Checks isInitialized via cached query
   * - If not initialized: sets pubkeyIndex to 0 (first tx will use setup entrypoint)
   * - If initialized: queries for pubkey index, executes enable/install if needed
   *
   * @param authenticator - The new authenticator to switch to
   * @param options - Send options (for fee payment)
   * @returns TxHash if a setup transaction was executed, undefined otherwise
   */
  public async switchAuthenticator(
    authenticator: ObsidionAuthenticatorInterface,
    options: SendInteractionOptions,
  ): Promise<TxHash | undefined> {
    // Check if account is initialized (uses cache)
    const isInitialized = await this.getIsInitializedCached()
    console.log("switchAuthenticator - isInitialized:", isInitialized)

    let txHash: TxHash | undefined

    if (!isInitialized) {
      // First tx: pubkeyIndex = 0 (setup entrypoint will handle install)
      console.log("switchAuthenticator - Not initialized, setting pubkeyIndex to 0")
      authenticator.setPubkeyIndex(0n)
    } else {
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
      const authenticatorStatus = await this.getAuthenticatorStatus(authenticator.getAddress())
      const needsEnableAuthenticator = authenticatorStatus === AuthenticatorStatus.DISABLED

      // Get pubkeys for this authenticator
      const pubkeys = await authenticator.getPubkeys()
      const pubkeyX = pubkeys.subarray(0, 32)
      const pubkeyY = pubkeys.subarray(32, 64)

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

      // Execute setup tx if needed (enable authenticator and/or install pubkey)
      if (needsEnableAuthenticator || needsInstallPubkey) {
        console.log("switchAuthenticator - Need to enable/install, executing setup tx...")
        const setupPayload = await this.createEnableInstallPayload(
          authenticator,
          needsEnableAuthenticator,
          needsInstallPubkey,
          pubkeyIndex,
        )

        if (setupPayload) {
          const tx = await this.sendTxWithFee(setupPayload, options.fee?.paymentMethod)
          txHash = tx.txHash
        }
      }

      // Set the pubkey index on authenticator
      authenticator.setPubkeyIndex(pubkeyIndex)
    }

    // Update the authenticator reference
    this.setAuthenticator(authenticator)

    return txHash
  }

  /**
   * Create payload to enable authenticator and/or install pubkey.
   * Used when switching to a new authenticator on an already-initialized account.
   */
  private async createEnableInstallPayload(
    authenticator: ObsidionAuthenticatorInterface,
    needsEnableAuthenticator: boolean,
    needsInstallPubkey: boolean,
    pubkeyIndex: bigint,
  ): Promise<ExecutionPayload | undefined> {
    const calls: ExecutionPayload[] = []

    // Enable authenticator if needed
    if (needsEnableAuthenticator) {
      console.log("Setup: Adding enable_authenticator call")
      const enablePayload = await this.getEnableAuthenticatorCall(authenticator.getAddress())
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

      const pubkeys = await authenticator.getPubkeys()
      const pubkeyX = pubkeys.subarray(0, 32)
      const pubkeyY = pubkeys.subarray(32, 64)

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

  public async sendTxWithFee(
    payload: ExecutionPayload,
    feePaymentMethod: FeePaymentMethod | undefined,
  ): Promise<FieldsOf<TxReceipt>> {
    if (!feePaymentMethod) {
      throw new Error("No fee payment method found")
    }

    const feeExecutionPayload = await feePaymentMethod.getExecutionPayload()
    const finalPayload = mergeExecutionPayloads([feeExecutionPayload, payload])

    try {
      const sendTx = async () => {
        return this.wallet.sendTx(
          finalPayload,
          toSendOptions({
            from: this.getAddress(),
            fee: { paymentMethod: feePaymentMethod },
          }),
        )
      }

      return await new SentTx(this.wallet, sendTx).wait()
    } catch (error) {
      console.error("Error sending tx:", error)
      throw error
    }
  }

  public async getEnableAuthenticatorCall(
    authenticatorAddress: AztecAddress,
  ): Promise<ExecutionPayload> {
    const obsidionAccountContract = await this.manager.getObsidionAccountContract(this.wallet)
    return await obsidionAccountContract.methods
      .enable_authenticator(authenticatorAddress)
      .request()
  }

  // /**
  //  * Check if an authenticator is valid (enabled and not disabled) on the account contract.
  //  * Uses unconstrained simulation.
  //  *
  //  * @param authenticatorAddress - The authenticator module address to check
  //  * @returns true if authenticator is enabled and not disabled
  //  */
  // public async isAuthenticatorValid(authenticatorAddress: AztecAddress): Promise<boolean> {
  //   try {
  //     const contract = await this.manager.getObsidionAccountContract(this.wallet)

  //     const status = await contract.methods
  //       .get_authenticator_status(authenticatorAddress)
  //       .simulate({
  //         from: this.getAddress(),
  //       })

  //     return status === AuthenticatorStatus.ENABLED
  //   } catch (error) {
  //     console.error("Error checking if authenticator is valid:", error)
  //     return false
  //   }
  // }

  /**
   * Get the status of an authenticator.
   * @param authenticatorAddress - The authenticator module address to check
   * @returns AuthenticatorStatus or undefined if error
   */
  public async getAuthenticatorStatus(
    authenticatorAddress?: AztecAddress,
  ): Promise<AuthenticatorStatus | undefined> {
    authenticatorAddress = authenticatorAddress ?? this.currentAuthenticator.getAddress()
    try {
      const contract = await this.manager.getObsidionAccountContract(this.wallet)
      const status = await contract.methods
        .get_authenticator_status(authenticatorAddress)
        .simulate({
          from: this.getAddress(),
        })
      return Number(status) as AuthenticatorStatus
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
      const result = await contract.methods.get_is_initialized().simulate({
        from: this.getAddress(),
      })
      return Boolean(result)
    } catch (error) {
      console.error("Error getting initialization status:", error)
      return false
    }
  }
}
