import { SendInteractionOptions, SentTx, toSendOptions } from "@aztec/aztec.js/contracts"
import { Account } from "@aztec/aztec.js/account"
import { computeAddressSecret, deriveMasterIncomingViewingSecretKey } from "@aztec/stdlib/keys"
import { DefaultAccountEntrypointOptions } from "@aztec/entrypoints/account"
import { GasSettings } from "@aztec/stdlib/gas"
import { ObsidionAccountEntrypoint } from "./ObsidionAccountEntrypoint.js"
import { Fr } from "@aztec/aztec.js/fields"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { CompleteAddress, NodeInfo } from "@aztec/stdlib/contract"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { TxExecutionRequest, TxHash, TxReceipt } from "@aztec/stdlib/tx"
import { ObsidionWallet } from "./ObsidionWallet.js"
import { ObsidionAuthenticatorInterface } from "./authenticators/interfaces.js"
import { ValidationMode } from "./authenticators/ValidationMode.js"
import { ObsidionAccountContractManager } from "./ObsidionAccountContractManager.js"
import {
  CallIntent,
  computeAuthWitMessageHash,
  IntentInnerHash,
} from "@aztec/aztec.js/authorization"
import { FieldsOf } from "@aztec/foundation/types"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { ExecutionPayload, mergeExecutionPayloads } from "@aztec/stdlib/tx"

// TODO: consider creating base class that handles basic state and logic
// TODO: consider moving part of switchAuthenticator logic to manager or authenticator service.
// TODO: add lookup validity method for public authwit ( not needed for private authwit in our architecture)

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
 * @param wallet - The ObsidionWallet instance
 * @param completeAddress - The complete address of the account
 * @param manager - The ObsidionAccountContractManager instance
 * @param authenticator - The initial authenticator interface
 * @param nodeInfo - The node information containing chain ID and rollup version
 */
export class ObsidionAccount implements Account {
  // Mutable reference to allow authenticator switching after install/reinstall
  private entrypoint: ObsidionAccountEntrypoint
  private currentAuthenticator: ObsidionAuthenticatorInterface
  private chainId: Fr
  private version: Fr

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

  public createTxExecutionRequest(
    exec: ExecutionPayload,
    gasSettings: GasSettings,
    options: DefaultAccountEntrypointOptions,
  ): Promise<TxExecutionRequest> {
    return (async () => {
      // make sure that account contract is registered
      await this.manager.ensureContractRegistered()
      return this.entrypoint.createTxExecutionRequest(exec, gasSettings, options)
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
  }

  /**
   * Create setup payload for non-lazy validation.
   * Includes: deploy account, enable authenticator, install pubkey as needed.
   */
  private async createSetupPayload(
    authenticator: ObsidionAuthenticatorInterface,
  ): Promise<ExecutionPayload | undefined> {
    const validationMode = authenticator.getValidationMode()
    console.log("createSetupPayload: ", validationMode)
    const calls: ExecutionPayload[] = []

    // 1. Deploy account if needed - check using the ACTUAL account address
    // Important: Use this.getAddress() to check, NOT a new contract class with the new authenticator
    // because the new authenticator has a different salt and would compute a different address
    // const contractInstanceFromNode = await this.wallet.node.getContract(this.getAddress())

    // if (!contractInstanceFromNode) {
    // Account not deployed yet - use the ORIGINAL authenticator to get correct deploy payload
    const deployPayload = await this.wallet.getDeployPayloadPromise(
      this.manager.getSecretKey(),
      this.manager.getSalt(),
    )
    if (deployPayload) {
      calls.push(deployPayload)
    }
    // }

    // 2. Enable authenticator if needed
    if (validationMode.needsEnableAuthenticator) {
      console.log("Setup: Adding enable_authenticator call")
      const enablePayload = await this.getEnableAuthenticatorCall(authenticator.getAddress())
      calls.push(enablePayload)
    }

    // 3. Install pubkey on authenticator if needed
    if (validationMode.needsInstallPubkey) {
      console.log(
        "Setup: Adding install call for pubkey index",
        validationMode.pubkeyIndex.toString(),
      )

      // Get the authenticator service to create the install call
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
        validationMode.pubkeyIndex,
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
   * Switch to a different authenticator.
   * Automatically determines validation mode by comparing salts.
   * - If salt matches: lazy validation (pubkeys from witness)
   * - If salt differs: non-lazy validation (queries chain for setup requirements)
   *
   * For non-lazy mode, executes a setup transaction to:
   * - Deploy account contract if needed
   * - Enable authenticator if needed
   * - Install pubkey on authenticator module if needed
   *
   * @param authenticator - The new authenticator to switch to
   * @returns TxReceipt if a setup transaction was executed, undefined otherwise
   */
  public async switchAuthenticator(
    authenticator: ObsidionAuthenticatorInterface,
    options: SendInteractionOptions,
  ): Promise<TxHash | undefined> {
    // Get the original salt from this account
    const originalSalt = this.manager.getSalt()
    const candidateSalt = await authenticator.getSalt()

    console.log("switchAuthenticator - originalSalt:", originalSalt.toString())
    console.log("switchAuthenticator - candidateSalt:", candidateSalt.toString())

    // Compare salts to determine if lazy mode
    const isLazy = Number(candidateSalt) === Number(originalSalt)
    console.log("switchAuthenticator - isLazy:", isLazy)

    let txHash: TxHash | undefined
    if (isLazy) {
      // Lazy mode: original authenticator + original pubkey, no setup needed
      const accountContractManager = await ObsidionAccountContractManager.create(
        this.manager.getSecretKey(),
        this.manager.getSalt(),
      )

      // We use original so lazy mode continues working even if contract upgrade happens.
      const classId = (await accountContractManager.getContractClassId()).originalClassId
      console.log("switchAuthenticator - classId:", classId.toString())

      // Query if lazy mode needs initialization (first lazy tx)
      const lazyModeStatus = await this.getLazyModeStatus()
      const needsInitLazy = lazyModeStatus === LazyModeStatus.UN_INITIALIZED
      console.log("switchAuthenticator - needsInitLazy:", needsInitLazy)

      // Initialize authenticator with lazy validation mode
      authenticator.setValidationMode(ValidationMode.lazy(classId, needsInitLazy))
    } else {
      // Non-lazy mode: query chain state and potentially execute setup transaction
      console.log("switchAuthenticator - Non-lazy mode: querying chain state...")

      // Get the authenticator service for this auth type
      const authService = this.wallet.getAuthenticatorService(authenticator.getAuthType())
      if (!authService) {
        throw new Error(
          `No authenticator service registered for auth type ${authenticator.getAuthType()}. ` +
            `Register it with wallet.registerAuthenticatorService() first.`,
        )
      }

      // Query if authenticator is valid (enabled and not disabled)
      const authenticatorStatus = await this.getAuthenticatorStatus(authenticator.getAddress())
      const needsEnableAuthenticator = authenticatorStatus === AuthenticatorStatus.DISABLED

      // Get pubkeys for this authenticator
      const pubkeys = await authenticator.getPubkeys()
      const pubkeyX = pubkeys.subarray(0, 32)
      const pubkeyY = pubkeys.subarray(32, 64)

      // Check if this specific pubkey is already installed (use service)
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
        // Pubkey not installed, get next available index (use service)
        pubkeyIndex = await authService.getLatestPubkeyIndex(
          this.getAddress(),
          authenticator.getAddress(),
        )
        needsInstallPubkey = true
      }

      // Set validation mode on authenticator
      const validationMode = ValidationMode.nonLazy({
        pubkeyIndex,
        needsEnableAuthenticator,
        needsInstallPubkey,
      })
      authenticator.setValidationMode(validationMode)

      // Execute setup transaction if any setup is needed
      if (needsEnableAuthenticator || needsInstallPubkey) {
        const setupPayload = await this.createSetupPayload(authenticator)
        if (!setupPayload) {
          throw new Error("Setup payload is undefined")
        }

        const tx = await this.sendTxWithFee(setupPayload, options.fee?.paymentMethod)
        txHash = tx.txHash
      }
    }

    // Update both the local reference AND the underlying account
    // This ensures the entrypoint uses the new authenticator's validation state
    this.currentAuthenticator = authenticator
    this.entrypoint.setAuthenticator(authenticator)

    return txHash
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
   * @returns AuthenticatorStatus or undefined if the status is not initialized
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
   * Get the status of lazy mode.
   * @returns LazyModeStatus or undefined if the status is not initialized
   */
  public async getLazyModeStatus(): Promise<LazyModeStatus | undefined> {
    try {
      const contract = await this.manager.getObsidionAccountContract(this.wallet)
      const status = await contract.methods.get_lazy_mode_status().simulate({
        from: this.getAddress(),
      })
      return Number(status) as LazyModeStatus
    } catch (error) {
      console.error("Error getting lazy mode status:", error)
      return undefined
    }
  }

  /**
   * Get an execution payload to disable lazy mode.
   * Once called, subsequent lazy entrypoint calls will fail.
   *
   * @returns Execution payload for disable_lazy_mode call
   */
  public async getDisableLazyModeCall(): Promise<ExecutionPayload> {
    const obsidionAccountContract = await this.manager.getObsidionAccountContract(this.wallet)
    return await obsidionAccountContract.methods.disable_lazy_mode().request()
  }
}
