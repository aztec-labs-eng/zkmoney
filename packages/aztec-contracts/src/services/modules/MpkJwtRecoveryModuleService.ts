import { BaseAccount, Account } from "@aztec/aztec.js/account"
import { DeployOptions } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { GasSettings } from "@aztec/stdlib/gas"
import { TxExecutionRequest } from "@aztec/stdlib/tx"
import { assert } from "ts-essentials"
import { ExecutionPayload, mergeExecutionPayloads } from "@aztec/stdlib/tx"
import {
  AccountFeePaymentMethodOptions,
  DefaultAccountEntrypointOptions,
} from "@aztec/entrypoints/account"
import { FunctionCall, FunctionSelector, FunctionType } from "@aztec/stdlib/abi"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { DEFAULT_CONTRACTS } from "../contractService/index.js"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import { MpkJwtRecoveryModuleContract } from "../../artifacts/MpkJwtRecoveryModule.js"
import { ObsidionRecoveryEntrypoint } from "../../obsidion/recovery/ObsidionRecoveryEntrypoint.js"
import { RecoveryPayload } from "../../obsidion/recovery/RecoveryPayload.js"
import { CapsuleBuilder } from "../../obsidion/recovery/CapsuleBuilder.js"
import type { RecoveryInstallArgs, RecoveryMethodArtifacts } from "../../obsidion/recovery/types.js"
import { ObsidionAccount } from "../../obsidion/index.js"
import { type JwtInput, serializeJwtInputToFields } from "../../email/utils.js"
import {
  MPK_JWT_CAPSULE_SLOT,
  MAX_RECOVERY_WITNESS_LEN,
  MAX_WITNESS_LEN,
  JWK_SERIALIZED_LEN,
} from "../../utils/constants.js"
import { MODULE_ID, RecoveryTransactionResult } from "../../utils/types.js"
import { MethodOptions, SendAndWaitTxRequestOptions, ServiceContractBase } from "../ServiceBase.js"

/**
 * Witness array layout for recovery auth witness.
 * NOTE: The Noir code (recovery_authwit.nr) currently has all indices set to 0 - this is a bug.
 * These indices represent the intended layout once the Noir code is fixed.
 */
const RECOVERY_MODULE_ADDRESS_INDEX = 0
const RECOVERY_INDEX_INDEX = 1
const RECOVERY_PARAM_CAPSULE_SLOT_INDEX = 2
const RECOVERY_SLOT_DOMAIN_SEPARATOR = 0x258b034f // 629867343 == keccak256("MpkJwtRecoveryModule")[0:4]
const MPK_HASH_DOMAIN_SEPARATOR = 0xaf305fd9 // 2939183065 == keccak256("mpkHash")[0:4]
const MPK_PREIMAGE_DOMAIN_SEPARATOR = 0x0c70284f // 208676943 == keccak256("mpkPreimage")[0:4]

export type MpkJwtProposeInputs = {
  /** The MPK preimage that hashes (with domain separator) to the on-chain mpk_hash. */
  mpkWithSaltPreimage: Fr
  /** JWT input from Google OAuth flow. */
  jwtInput: JwtInput
}

export type RecoveryNote = {
  delay: bigint
  expiry: bigint
  email_hash: bigint
  mpk_hash: bigint
  owner: AztecAddress
  new_authmod_address: AztecAddress
  randomness: bigint
}
/**
 * Singleton-style service for the MPK/JWT recovery module contract.
 *
 * This service handles:
 * - Module deployment and address management
 * - Building install/uninstall calls for recovery notes
 * - Building propose/execute recovery transaction requests
 * - Building recovery auth witnesses and capsules (MPK+JWT method)
 *
 * IMPORTANT:
 * - This service is NOT an authenticator service (it does not sign normal txs).
 * - It is safe to share across multiple accounts.
 * - Recovery flows require the account to be publicly deployed first.
 *
 * Capsule layout for propose_recovery (matches recovery_authwit.nr):
 * ```
 * baseSlot -> [mpkSlot, jwtSlot]        (2 u32 values indicating nested slots)
 * mpkSlot  -> [mpkWithSaltPreimage]     (1 Field)
 * jwtSlot  -> JWTInput serialized       (JWK_SERIALIZED_LEN Fields)
 * ```
 */
export class MpkJwtRecoveryModuleService extends ServiceContractBase {
  private deployer: BaseAccount | undefined

  constructor(wallet: ObsidionWallet, deployer?: BaseAccount, moduleAddress?: AztecAddress) {
    super(DEFAULT_CONTRACTS.mpkJwtRecoveryModule, wallet, moduleAddress)
    this.deployer = deployer
  }

  private async getModuleContract(): Promise<MpkJwtRecoveryModuleContract> {
    return (await this.getContract()) as MpkJwtRecoveryModuleContract
  }

  /**
   * Deploy a new module instance and persist its address in ContractService if you wire it up later.
   */
  async deployModule(
    admin: AztecAddress,
    emailRegistryAddress: AztecAddress,
    minimumDelay: bigint,
    maximumDelay: bigint,
    minimumExpiry: bigint,
    maximumExpiry: bigint,
    options?: DeployOptions,
  ): Promise<MpkJwtRecoveryModuleContract> {
    assert(this.deployer, "deployer is required")

    const deployed = await this.deployContract(
      this.deployer,
      [admin, emailRegistryAddress, minimumDelay, maximumDelay, minimumExpiry, maximumExpiry],
      options,
    )
    return deployed as MpkJwtRecoveryModuleContract
  }

  /**
   * Get the latest recovery index for an account.
   * This should be called before installing a new recovery note to get the next available index.
   *
   * @returns The next available recovery index (>= 0)
   */
  async getLatestRecoveryIndex(account: AztecAddress): Promise<bigint> {
    assert(!account.isZero(), "account address cannot be zero")
    const mod = await this.getModuleContract()
    const res = await mod.methods.get_latest_recovery_index(account).simulate({ from: account })
    return BigInt(res)
  }

  /**
   * Check if a recovery note is installed for an account and recovery index.
   */
  async getRecoveryNote(account: AztecAddress, recoveryIndex: bigint): Promise<RecoveryNote> {
    const mod = await this.getModuleContract()
    const recoveryNote = await mod.methods
      .get_recovery_note(account, recoveryIndex)
      .simulate({ from: account })
    return recoveryNote
  }

  /**
   * Check if a recovery note is nullified.
   *
   * @param account - The account to check
   * @param recoveryIndex - The recovery index to check
   * @returns True if the recovery note is nullified
   */
  async isRecoveryNoteNullified(account: AztecAddress, recoveryIndex: bigint): Promise<boolean> {
    const recoverySlot = await this.computeRecoverySlot(account, recoveryIndex)
    const mod = await this.getModuleContract()
    try {
      const call = await mod.methods.is_nullified(recoverySlot).getFunctionCall()
      const rawResult = await this.wallet.simulatePublicCalls([call])
      return rawResult[0]?.[0]?.toBigInt() !== 0n
    } catch (error) {
      console.log("simulatePublicCalls failed, falling back:", error)
      const isNullified = await mod.methods.is_nullified(recoverySlot).simulate({ from: account })
      return isNullified
    }
  }

  /**
   * Validate and normalize install args for the recovery module.
   *
   * @param args - Install arguments to validate
   * @returns Validated install arguments
   * @throws Error if validation fails
   */
  validateInstallArgs(args: RecoveryInstallArgs): RecoveryInstallArgs {
    assert(!args.mpkHash.isZero(), "mpkHash cannot be zero")
    assert(!args.emailHash.isZero(), "emailHash cannot be zero")
    assert(!args.newAuthmodAddress.isZero(), "newAuthmodAddress cannot be zero")
    return args
  }

  // ============================================================================
  // Execution Methods (User-facing with full ServiceBase support)
  // ============================================================================

  /**
   * Full setup: enable recovery module + install recovery note.
   * Called by the user to set up recovery from scratch.
   *
   * This handles:
   * 1. Enable the recovery module as an authenticator on the account (if not enabled)
   * 2. Install the recovery note on the recovery module
   *
   * Emits status events and supports profiling.
   *
   * @param account - The ObsidionAccount to setup recovery for
   * @param installArgs - The installation arguments for the recovery note
   * @param options - Method options (sendOptions, profile)
   * @returns Transaction result
   */
  async setup(
    account: ObsidionAccount,
    installArgs: RecoveryInstallArgs,
    options?: MethodOptions,
  ): Promise<RecoveryTransactionResult> {
    this.emitInit()

    const setupPayload = await this.buildRecoverySetupPayload(account, installArgs)
    if (!setupPayload) {
      throw new Error("Setup payload is empty - recovery may already be configured")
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
        profileLabel: "recovery-setup",
      },
    )
  }

  /**
   * Install a recovery note on the recovery module.
   * Use this when the recovery module is already enabled and you just want to add a new note.
   *
   * Emits status events and supports profiling.
   *
   * @param account - The account to install recovery for
   * @param installArgs - The installation arguments for the recovery note
   * @param options - Method options (sendOptions, profile)
   * @returns Transaction result
   */
  async install(
    account: Account,
    installArgs: RecoveryInstallArgs,
    options?: MethodOptions,
  ): Promise<RecoveryTransactionResult> {
    this.emitInit()

    const sendOptions =
      options?.sendOptions ?? (await this.wallet.getDefaultSendOptions(account.getAddress()))

    const initFn = async () => {
      const mod = await this.getModuleContract()
      const interaction = mod.methods.install(
        installArgs.recoveryIndex,
        installArgs.mpkHash,
        installArgs.emailHash,
        installArgs.delay,
        installArgs.expiry,
        installArgs.newAuthmodAddress,
      )
      return { interaction }
    }

    const buildResult = ({ txHash }: { txHash: string }) => ({ txHash })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
    })
  }

  /**
   * Uninstall a recovery note.
   *
   * Emits status events and supports profiling.
   *
   * @param account - The account to uninstall recovery for
   * @param recoveryIndex - The recovery index to uninstall
   * @param options - Method options (sendOptions, profile)
   * @returns Transaction result
   */
  async uninstall(
    account: Account,
    recoveryIndex: Fr,
    options?: MethodOptions,
  ): Promise<RecoveryTransactionResult> {
    this.emitInit()

    const sendOptions =
      options?.sendOptions ?? (await this.wallet.getDefaultSendOptions(account.getAddress()))

    const initFn = async () => {
      const mod = await this.getModuleContract()
      const interaction = mod.methods.uninstall(recoveryIndex)
      return { interaction }
    }

    const buildResult = ({ txHash }: { txHash: string }) => ({ txHash })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
    })
  }

  /**
   * Cancel a pending recovery proposal.
   * Called by the account owner to cancel a recovery that was proposed.
   *
   * Emits status events and supports profiling.
   *
   * @param account - The account to cancel recovery for
   * @param recoveryIndex - The recovery index to cancel
   * @param options - Method options (sendOptions, profile)
   * @returns Transaction result
   */
  async cancel(
    account: Account,
    recoveryIndex: bigint,
    options?: MethodOptions,
  ): Promise<RecoveryTransactionResult> {
    this.emitInit()

    const sendOptions =
      options?.sendOptions ?? (await this.wallet.getDefaultSendOptions(account.getAddress()))

    const initFn = async () => {
      const mod = await this.getModuleContract()
      const interaction = mod.methods.cancel_recovery(recoveryIndex)
      return { interaction }
    }

    const buildResult = ({ txHash }: { txHash: string }) => ({ txHash })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
    })
  }

  /**
   * Propose recovery using MPK+JWT verification.
   * This is the first step of the recovery flow - after delay passes, executeRecovery can be called.
   *
   * Emits status events and supports profiling.
   *
   * @param params - Parameters for the propose recovery operation
   * @param options - Method options (profile)
   * @returns Transaction result
   */
  async proposeRecovery(
    params: {
      /** Account address initiating recovery. */
      account: AztecAddress
      /** Message hash for auth witness lookup. */
      outerHash: Fr
      /** Recovery index from getLatestRecoveryIndex(). */
      recoveryIndex: bigint
      /** Optional setup call to run first (e.g. fee payer setup). */
      setupCall?: FunctionCall
      /** Method-specific inputs (MPK preimage, JWT). */
      methodInputs: MpkJwtProposeInputs
      options?: {
        feePaymentMethodOptions: number
        cancellable?: boolean
      }
    },
    options?: SendAndWaitTxRequestOptions,
  ): Promise<RecoveryTransactionResult> {
    this.emitInit()

    return this.sendAndWaitTxRequest(
      async () => {
        const txRequest = await this.buildProposeRecoveryTxRequest(params)
        return { txRequest }
      },
      ({ txHash }) => ({ txHash }),
      {
        profile: options?.profile,
        profileLabel: options?.profileLabel ?? "entrypoint_propose_recovery",
      },
    )
  }

  /**
   * Execute recovery after delay period has passed.
   * This is the second step of the recovery flow - must be called after proposeRecovery.
   *
   * Emits status events and supports profiling.
   *
   * @param params - Parameters for the execute recovery operation
   * @param options - Method options (profile)
   * @returns Transaction result
   */
  async executeRecovery(
    params: {
      /** Account address executing recovery. */
      account: ObsidionAccount
      /** Recovery index that was used in propose_recovery. */
      recoveryIndex: bigint
      /** Address of the new authenticator module to enable. */
      newAuthenticatorAddress: AztecAddress
      /** install(...) call payload for the new authenticator module. */
      newAuthenticatorInstallCall: ExecutionPayload
      /** Optional setup call to run first (e.g. fee payer setup). */
      setupCall?: FunctionCall
      options?: {
        feePaymentMethodOptions: AccountFeePaymentMethodOptions
        cancellable: boolean
      }
    },
    options?: SendAndWaitTxRequestOptions,
  ): Promise<RecoveryTransactionResult> {
    this.emitInit()

    return this.sendAndWaitTxRequest(
      async () => {
        const txRequest = await this.buildExecuteRecoveryTxRequest(params)
        return { txRequest }
      },
      ({ txHash }) => ({ txHash }),
      {
        profile: options?.profile,
        profileLabel: options?.profileLabel ?? "entrypoint_execute_recovery",
      },
    )
  }

  // ============================================================================
  // Payload Builder Methods (for advanced composition)
  // ============================================================================

  /**
   * Build an ExecutionPayload for installing a recovery note.
   * The returned payload can be included in an account transaction.
   */
  async getInstallCall(args: RecoveryInstallArgs): Promise<ExecutionPayload> {
    // Validate args
    this.validateInstallArgs(args)

    const mod = await this.getModuleContract()
    return await mod.methods
      .install(
        args.recoveryIndex,
        args.mpkHash,
        args.emailHash,
        args.delay,
        args.expiry,
        args.newAuthmodAddress,
      )
      .request()
  }

  /**
   * Build a combined setup payload for recovery installation.
   *
   * This handles the full setup flow for enabling recovery on an account:
   * 1. Deploy account publicly (if not already deployed)
   * 2. Enable the recovery module as an authenticator on the account
   * 3. Install the recovery note on the recovery module
   *
   * Similar to `createSetupPayload` in ObsidionAccount but for recovery.
   *
   * @param account - The account to setup recovery for
   * @param installArgs - The installation arguments for the recovery note
   * @returns ExecutionPayload containing all necessary calls, or undefined if nothing to do
   */
  async buildRecoverySetupPayload(
    account: ObsidionAccount,
    installArgs: RecoveryInstallArgs,
  ): Promise<ExecutionPayload | undefined> {
    const payloads: ExecutionPayload[] = []
    const moduleAddress = await this.getContractAddress()

    // 1. Check if recovery module is enabled, if not add enable_authenticator call
    // Check if recovery module already enabled
    let isModuleEnabled = false
    try {
      isModuleEnabled = (await account.getModuleStatus(moduleAddress)) === true
    } catch {
      // If simulation fails (e.g., account not deployed), assume not enabled
      isModuleEnabled = false
    }

    if (!isModuleEnabled) {
      console.log("buildRecoverySetupPayload: Recovery module not enabled, adding enable call")
      const enablePayload = await account.getEnableModuleCall(moduleAddress, MODULE_ID.RECOVERY)
      payloads.push(enablePayload)
    }

    // 2. Add install call for recovery note
    console.log("buildRecoverySetupPayload: Adding install recovery note call")
    const installPayload = await this.getInstallCall(installArgs)
    payloads.push(installPayload)

    if (payloads.length > 0) {
      return mergeExecutionPayloads(payloads)
    }

    return undefined
  }

  /**
   * Build an ExecutionPayload for uninstalling/canceling a recovery note.
   */
  async getUninstallCall(args: { recoveryIndex: Fr }) {
    const mod = await this.getModuleContract()
    return await mod.methods.uninstall(args.recoveryIndex).request()
  }

  async getCancelCall(recoveryIndex: bigint): Promise<ExecutionPayload> {
    const mod = await this.getModuleContract()
    return await mod.methods.cancel_recovery(recoveryIndex).request()
  }

  /**
   * Build the recovery auth witness and capsules for propose_recovery.
   *
   * The returned artifacts contain everything needed to authorize the
   * propose_recovery call on the recovery module.
   *
   * @param params - Recovery parameters including method-specific inputs
   * @returns Auth witnesses and capsules for the transaction
   */
  async buildProposeArtifacts(
    params: {
      /** Address of the recovery module contract. */
      recoveryModuleAddress: AztecAddress
      /** Index of this recovery setup. */
      recoveryIndex: bigint
      /** outerHash = RecoveryPayload.hash() - the message hash for auth witness. */
      outerHash: Fr
    } & MpkJwtProposeInputs,
  ): Promise<RecoveryMethodArtifacts> {
    const { recoveryModuleAddress, recoveryIndex, outerHash, mpkWithSaltPreimage, jwtInput } =
      params

    assert(!recoveryModuleAddress.isZero(), "recoveryModuleAddress cannot be zero")
    assert(!outerHash.isZero(), "outerHash cannot be zero")

    // Serialize JWT input to field array using shared utility
    const jwtFields = serializeJwtInputToFields(jwtInput)

    // Validate serialized length matches Noir expectation
    if (jwtFields.length !== JWK_SERIALIZED_LEN) {
      throw new Error(
        `JWT serialization length mismatch: got ${jwtFields.length}, expected ${JWK_SERIALIZED_LEN}. ` +
          `Update JWK_SERIALIZED_LEN constant or check JWTInput serialization.`,
      )
    }

    // Build capsules using CapsuleBuilder:
    // Capsule layout (matches recovery_authwit.nr):
    //   baseSlot -> [mpkSlot, jwtSlot]        (pointer capsule)
    //   mpkSlot  -> [mpkWithSaltPreimage]     (1 Field)
    //   jwtSlot  -> JWTInput serialized       (JWK_SERIALIZED_LEN Fields)
    const builder = new CapsuleBuilder(recoveryModuleAddress, MPK_JWT_CAPSULE_SLOT)
    builder.addPointerCapsule([
      new Fr(MPK_JWT_CAPSULE_SLOT + 1n),
      new Fr(MPK_JWT_CAPSULE_SLOT + 2n),
    ])
    builder.addCapsule([mpkWithSaltPreimage])
    builder.addCapsule(jwtFields)

    // Build witness array with correct indices
    const witness: Fr[] = new Array(MAX_RECOVERY_WITNESS_LEN).fill(Fr.ZERO)
    witness[RECOVERY_MODULE_ADDRESS_INDEX] = recoveryModuleAddress.toField()
    witness[RECOVERY_INDEX_INDEX] = new Fr(recoveryIndex)
    witness[RECOVERY_PARAM_CAPSULE_SLOT_INDEX] = new Fr(MPK_JWT_CAPSULE_SLOT)

    const authWitness = new AuthWitness(outerHash, witness)

    return {
      outerHash,
      authWitnesses: [authWitness],
      capsules: builder.build(),
    }
  }

  /**
   * Build a TxExecutionRequest for account.entrypoint_propose_recovery.
   *
   * ## outerHash Design Note
   *
   * The `outerHash` is the message hash that the recovery module uses to load its auth witness
   * and capsules. In the ideal design, `outerHash = RecoveryPayload.hash()`. However, this creates
   * a circular dependency:
   *
   * 1. We need `outerHash` to build the `propose_recovery(outerHash)` call
   * 2. We need that call to build the `RecoveryPayload`
   * 3. We need the payload to compute `RecoveryPayload.hash()` = `outerHash`
   *
   * Current workaround: Accept `outerHash` as an external parameter. The caller should compute it
   * based on their recovery commitment scheme. This will be refined once the Noir contract design
   * is finalized.
   *
   * @param params - Parameters for building the propose recovery transaction
   * @returns TxExecutionRequest ready for proving and sending
   */
  async buildProposeRecoveryTxRequest(params: {
    /** Account address initiating recovery. */
    account: AztecAddress
    /** Message hash for auth witness lookup. See design note above. */
    outerHash: Fr
    /** Recovery index from getLatestRecoveryIndex(). */
    recoveryIndex: bigint
    /** Optional setup call to run first (e.g. fee payer setup). */
    setupCall?: FunctionCall
    /** Method-specific inputs (MPK preimage, JWT). */
    methodInputs: MpkJwtProposeInputs
    options?: {
      feePaymentMethodOptions: number
      cancellable?: boolean
    }
  }): Promise<TxExecutionRequest> {
    assert(!params.account.isZero(), "account address cannot be zero")
    assert(!params.outerHash.isZero(), "outerHash cannot be zero")

    const mod = await this.getModuleContract()

    // Build recovery payload calls.
    // The propose_recovery call takes outerHash so the module can use it to load auth witness.
    const proposeCallPayload = await mod.methods.propose_recovery(params.outerHash).request()
    const proposeCall = proposeCallPayload.calls[0]!

    const calls: FunctionCall[] = params.setupCall ? [params.setupCall, proposeCall] : [proposeCall]
    const recoveryPayload = await RecoveryPayload.fromCalls(calls)

    // Compute recovery_payload.hash() - this is the hash the account's entrypoint uses
    // to look up which recovery module should handle this request
    const recoveryPayloadHash = await recoveryPayload.hash()

    // Build the recovery module's auth witness and capsules (for outerHash)
    const artifacts = await this.buildProposeArtifacts({
      recoveryModuleAddress: mod.address,
      recoveryIndex: params.recoveryIndex,
      outerHash: params.outerHash,
      ...params.methodInputs,
    })

    // Build the account's auth witness (for recoveryPayloadHash)
    // This tells the account which recovery module should handle this request.
    // Layout matches ObsidionAuthWitness: authmod_address at index 0.
    const accountWitness: Fr[] = new Array(MAX_WITNESS_LEN).fill(Fr.ZERO)
    accountWitness[0] = mod.address.toField() // AUTHMOD_ADDRESS_INDEX = 0
    const accountAuthWitness = new AuthWitness(recoveryPayloadHash, accountWitness)

    // Combine both auth witnesses: account's first (for payload verification),
    // then recovery module's (for MPK+JWT verification)
    const allAuthWitnesses = [accountAuthWitness, ...artifacts.authWitnesses]

    const { l1ChainId, rollupVersion, gasSettings } = await this.getNodeParams()
    const entrypoint = new ObsidionRecoveryEntrypoint(params.account, l1ChainId, rollupVersion)

    return await entrypoint.createProposeRecoveryTxExecutionRequest(
      recoveryPayload.encodedCalls,
      gasSettings,
      params.options ?? this.getDefaultAccountEntrypointOptions(),
      allAuthWitnesses,
      artifacts.capsules,
    )
  }

  /**
   * Build a TxExecutionRequest for account.entrypoint_execute_recovery.
   *
   * This executes a previously proposed recovery after the delay period has passed.
   * The recovery payload contains:
   * 1. (Optional) Setup call (e.g., fee payer)
   * 2. is_recovery_executable check on the module
   * 3. Marker slot for enable_authenticator (non-zero target = enable, zero = skip)
   * 4. install on the new authenticator module (private call)
   *
   * Note: The enable_authenticator call is NOT executed from the payload. Instead,
   * the Noir contract checks if the marker slot has a non-zero target_address and
   * calls _enable_authenticator internally if needed.
   *
   * @param params - Parameters for building the execute recovery transaction
   * @returns TxExecutionRequest ready for proving and sending
   */
  async buildExecuteRecoveryTxRequest(params: {
    /** Account address executing recovery. */
    account: ObsidionAccount
    /** Recovery index that was used in propose_recovery. */
    recoveryIndex: bigint
    /** Address of the new authenticator module to enable. */
    newAuthenticatorAddress: AztecAddress
    /** install(...) call payload for the new authenticator module. */
    newAuthenticatorInstallCall: ExecutionPayload
    /** Optional setup call to run first (e.g. fee payer setup). */
    setupCall?: FunctionCall
    options?: {
      feePaymentMethodOptions: AccountFeePaymentMethodOptions
      cancellable: boolean
    }
  }): Promise<TxExecutionRequest> {
    assert(!params.account.getAddress().isZero(), "account address cannot be zero")
    assert(!params.newAuthenticatorAddress.isZero(), "newAuthenticatorAddress cannot be zero")
    assert(
      params.newAuthenticatorInstallCall.calls.length > 0,
      "newAuthenticatorInstallCall must have at least one call",
    )

    const mod = await this.getModuleContract()
    const calls: FunctionCall[] = []

    // Build the call sequence that matches payloads.nr::execute_recovery():
    // 1. is_recovery_executable - validates the proposal is ready
    const isExecPayload = await mod.methods.is_recovery_executable(params.recoveryIndex).request()
    const isExecCall = isExecPayload.calls[0]
    if (isExecCall) {
      calls.push(isExecCall)
    }

    // 2. Marker slot for enable_authenticator decision
    // The Noir contract only checks target_address.is_zero() at this slot:
    // - Non-zero target = call _enable_authenticator internally
    // - Zero target = skip enabling (authenticator already enabled)
    const isModuleEnabled =
      (await params.account.getModuleStatus(params.newAuthenticatorAddress)) === true

    if (!isModuleEnabled) {
      // Put marker with non-zero target_address to signal "enable needed"
      const enableMarker = FunctionCall.from({
        name: "enable_authenticator_marker",
        to: params.newAuthenticatorAddress, // Non-zero = enable
        selector: FunctionSelector.empty(),
        type: FunctionType.PUBLIC,
        hideMsgSender: false,
        isStatic: false,
        args: [],
        returnTypes: [],
      })
      calls.push(enableMarker)
    } else {
      // Zero target = skip enabling
      calls.push(FunctionCall.empty())
    }

    // 3. install - private call on new authenticator module to install key/note
    const installCall = params.newAuthenticatorInstallCall.calls[0]
    if (installCall) {
      calls.push(installCall)
    }

    // If setup call provided, prepend it
    const finalCalls: FunctionCall[] = params.setupCall ? [params.setupCall, ...calls] : calls
    const recoveryPayload = await RecoveryPayload.fromCalls(finalCalls)

    // Compute recovery_payload.hash() - the account's entrypoint uses this
    // to look up which recovery module should handle this request
    const recoveryPayloadHash = await recoveryPayload.hash()

    // Build the account's auth witness (for recoveryPayloadHash)
    // This tells the account which recovery module should handle this request.
    // Layout matches ObsidionAuthWitness: authmod_address at index 0.
    const accountWitness: Fr[] = new Array(MAX_WITNESS_LEN).fill(Fr.ZERO)
    accountWitness[0] = mod.address.toField() // AUTHMOD_ADDRESS_INDEX = 0
    const accountAuthWitness = new AuthWitness(recoveryPayloadHash, accountWitness)

    const { l1ChainId, rollupVersion, gasSettings } = await this.getNodeParams()
    const entrypoint = new ObsidionRecoveryEntrypoint(
      params.account.getAddress(),
      l1ChainId,
      rollupVersion,
    )

    // Execute path does not need method-specific capsules; the module validates
    // the proposal using on-chain state from the earlier propose_recovery.
    return await entrypoint.createExecuteRecoveryTxExecutionRequest(
      recoveryPayload.encodedCalls,
      gasSettings,
      params.options ?? this.getDefaultAccountEntrypointOptions(),
      [accountAuthWitness], // Account auth witness to identify recovery module
      [], // No capsules needed for execute
    )
  }

  private getDefaultAccountEntrypointOptions(): DefaultAccountEntrypointOptions {
    return {
      feePaymentMethodOptions: AccountFeePaymentMethodOptions.EXTERNAL,
      cancellable: true,
    }
  }

  private async computeRecoverySlot(account: AztecAddress, recoveryIndex: bigint): Promise<Fr> {
    const mod = await this.getModuleContract()
    const recoverySlot = await poseidon2HashWithSeparator(
      [mod.address.toField(), account.toField(), recoveryIndex],
      RECOVERY_SLOT_DOMAIN_SEPARATOR,
    )
    return recoverySlot
  }

  private async getNodeParams(): Promise<{
    l1ChainId: number
    rollupVersion: number
    gasSettings: GasSettings
  }> {
    const nodeInfo = await this.wallet.node.getNodeInfo()
    const gasSettings = GasSettings.default({
      maxFeesPerGas: await this.wallet.node.getCurrentBaseFees(),
    })
    return {
      l1ChainId: nodeInfo.l1ChainId,
      rollupVersion: nodeInfo.rollupVersion,
      gasSettings,
    }
  }

  async computeMpkHash(mpkPreimage: Fr): Promise<Fr> {
    return await poseidon2HashWithSeparator([mpkPreimage.toBigInt()], MPK_HASH_DOMAIN_SEPARATOR)
  }

  async computeMpkPreimage(mpkHash: Fr): Promise<Fr> {
    return await poseidon2HashWithSeparator([mpkHash.toBigInt()], MPK_PREIMAGE_DOMAIN_SEPARATOR)
  }
}
