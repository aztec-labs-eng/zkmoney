import { BaseAccount, Salt } from "@aztec/aztec.js/account"
import { DeployOptions } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { GasSettings } from "@aztec/stdlib/gas"
import { TxExecutionRequest } from "@aztec/stdlib/tx"
import { assert } from "ts-essentials"
import { ExecutionPayload, mergeExecutionPayloads } from "@aztec/entrypoints/payload"

import { ContractService } from "./index.js"
import type { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { ObsidionAccountContract } from "../artifacts/ObsidionAccount.js"
import { MpkJwtRecoveryModuleContract } from "../artifacts/MpkJwtRecoveryModule.js"
import { ObsidionRecoveryEntrypoint } from "../obsidion/recovery/ObsidionRecoveryEntrypoint.js"
import { RecoveryPayload } from "../obsidion/recovery/RecoveryPayload.js"
import {
  MpkJwtRecoveryMethod,
  type MpkJwtProposeInputs,
} from "../obsidion/recovery/methods/MpkJwtRecoveryMethod.js"
import type { RecoveryInstallArgs } from "../obsidion/recovery/types.js"
import type { FunctionCall } from "@aztec/stdlib/abi"
import { ObsidionAccountContractClass } from "../obsidion/ObsidionAccountContractClass.js"
import type { ObsidionAuthenticatorInterface } from "../obsidion/authenticators/interfaces.js"

/**
 * Singleton-style service for the MPK/JWT recovery module contract.
 *
 * This service handles:
 * - Module deployment and address management
 * - Building install/uninstall calls for recovery notes
 * - Building propose/execute recovery transaction requests
 *
 * IMPORTANT:
 * - This service is NOT an authenticator service (it does not sign normal txs).
 * - It is safe to share across multiple accounts.
 * - Recovery flows require the account to be publicly deployed first.
 */
export class MpkJwtRecoveryModuleService {
  private contractService: ContractService = ContractService.getInstance()
  private moduleAddress: AztecAddress | undefined
  private moduleContract: MpkJwtRecoveryModuleContract | undefined
  private method: MpkJwtRecoveryMethod = new MpkJwtRecoveryMethod()

  constructor(
    private wallet: ObsidionWallet,
    private deployer: BaseAccount,
    moduleAddress?: AztecAddress,
  ) {
    this.moduleAddress = moduleAddress
  }

  /**
   * Deploy a new module instance and persist its address in ContractService if you wire it up later.
   */
  async deployModule(
    admin: AztecAddress,
    emailRegistryAddress: AztecAddress,
    options?: DeployOptions,
  ): Promise<MpkJwtRecoveryModuleContract> {
    const sendOpts =
      options ?? (await this.wallet.getDefaultPaymentOptions(this.deployer.getAddress(), true))
    const contract = (
      await MpkJwtRecoveryModuleContract.deploy(
        this.wallet,
        MpkJwtRecoveryModuleContract.artifact,
        admin,
        emailRegistryAddress,
      )
        .send(sendOpts)
        .wait()
    ).contract

    this.moduleAddress = contract.address
    this.moduleContract = contract
    return contract
  }

  async getModuleAddress(): Promise<AztecAddress> {
    if (!this.moduleAddress) {
      throw new Error("MpkJwtRecoveryModuleService: module address not set (deployModule first)")
    }
    return this.moduleAddress
  }

  async getModuleContract(): Promise<MpkJwtRecoveryModuleContract> {
    if (this.moduleContract) return this.moduleContract
    const address = await this.getModuleAddress()
    this.moduleContract = await MpkJwtRecoveryModuleContract.at(
      address,
      MpkJwtRecoveryModuleContract.artifact,
      this.wallet,
    )
    return this.moduleContract
  }

  /**
   * Get the latest recovery index for an account.
   * This should be called before installing a new recovery note to get the next available index.
   */
  async getLatestRecoveryIndex(account: AztecAddress): Promise<Fr> {
    assert(!account.isZero(), "account address cannot be zero")
    const mod = await this.getModuleContract()
    const res = await mod.methods.get_latest_recovery_index(account).simulate({ from: account })
    return new Fr(res)
  }

  /**
   * Build an ExecutionPayload for installing a recovery note.
   * The returned payload can be included in an account transaction.
   */
  async getInstallCall(args: RecoveryInstallArgs): Promise<ExecutionPayload> {
    // Validate args through the method
    this.method.buildInstallArgs(args)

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
   * Similar to `createSetupPayload` in ObsidionAccountWithSecretKey but for recovery.
   *
   * @param params - Parameters for building the setup payload
   * @returns ExecutionPayload containing all necessary calls, or undefined if nothing to do
   */
  async buildRecoverySetupPayload(params: {
    /** The account to setup recovery for */
    accountAddress: AztecAddress
    /** Secret key for the account (needed for deploy payload) */
    secretKey: Fr
    /** Salt used for account deployment */
    salt: Salt
    /** The authenticator used by the account (for contract class creation) */
    authenticator: ObsidionAuthenticatorInterface
    /** Recovery install arguments */
    installArgs: RecoveryInstallArgs
  }): Promise<ExecutionPayload | undefined> {
    const payloads: ExecutionPayload[] = []
    const moduleAddress = await this.getModuleAddress()

    // 1. Check if account is deployed, if not get deploy payload
    const contractInstanceFromNode = await this.wallet.node.getContract(params.accountAddress)

    if (!contractInstanceFromNode) {
      console.log("buildRecoverySetupPayload: Account not deployed, adding deploy payload")

      const contractClass = await ObsidionAccountContractClass.create(
        params.authenticator,
        params.secretKey,
      )

      const deployPayload = await this.wallet.getDeployPayloadPromise(
        params.secretKey,
        params.salt,
        contractClass,
      )

      if (deployPayload) {
        payloads.push(deployPayload)
      }
    }

    // 2. Check if recovery module is enabled, if not add enable_authenticator call
    const accountContract = await ObsidionAccountContract.at(
      params.accountAddress,
      ObsidionAccountContract.artifact,
      this.wallet,
    )

    // Check if recovery module already enabled
    let isModuleEnabled = false
    try {
      isModuleEnabled = await accountContract.methods
        .is_authenticator_valid(moduleAddress)
        .simulate({ from: params.accountAddress })
    } catch {
      // If simulation fails (e.g., account not deployed), assume not enabled
      isModuleEnabled = false
    }

    if (!isModuleEnabled) {
      console.log("buildRecoverySetupPayload: Recovery module not enabled, adding enable call")
      const enableCall = accountContract.methods.enable_authenticator(moduleAddress)
      payloads.push(await enableCall.request())
    }

    // 3. Add install call for recovery note
    console.log("buildRecoverySetupPayload: Adding install recovery note call")
    const installPayload = await this.getInstallCall(params.installArgs)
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
    recoveryIndex: Fr
    /** Optional setup call to run first (e.g. fee payer setup). */
    setupCall?: FunctionCall
    /** Method-specific inputs (MPK preimage, JWT). */
    methodInputs: MpkJwtProposeInputs
    gasSettings: GasSettings
    chainId: number
    version: number
    options: {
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

    const artifacts = await this.method.buildProposeArtifacts({
      recoveryModuleAddress: mod.address,
      recoveryIndex: params.recoveryIndex,
      outerHash: params.outerHash,
      ...params.methodInputs,
    })

    const entrypoint = new ObsidionRecoveryEntrypoint(
      params.account,
      params.chainId,
      params.version,
    )

    return await entrypoint.createProposeRecoveryTxExecutionRequest(
      recoveryPayload.encodedCalls,
      params.gasSettings,
      {
        feePaymentMethodOptions: params.options.feePaymentMethodOptions,
        cancellable: !!params.options.cancellable,
      },
      artifacts.authWitnesses,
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
   * 3. enable_authenticator on the account (public call)
   * 4. install on the new authenticator module (private call)
   *
   * NOTE: Full E2E is blocked until Noir selector constants are finalized.
   * The call order and selectors in recovery_payload.nr must match this builder.
   *
   * @param params - Parameters for building the execute recovery transaction
   * @returns TxExecutionRequest ready for proving and sending
   */
  async buildExecuteRecoveryTxRequest(params: {
    /** Account address executing recovery. */
    account: AztecAddress
    /** Recovery index that was used in propose_recovery. */
    recoveryIndex: Fr
    /** Address of the new authenticator module to enable. */
    newAuthenticatorAddress: AztecAddress
    /** install(...) call payload for the new authenticator module. */
    newAuthenticatorInstallCall: ExecutionPayload
    /** Optional setup call to run first (e.g. fee payer setup). */
    setupCall?: FunctionCall
    gasSettings: GasSettings
    chainId: number
    version: number
    options: {
      feePaymentMethodOptions: number
      cancellable?: boolean
    }
  }): Promise<TxExecutionRequest> {
    assert(!params.account.isZero(), "account address cannot be zero")
    assert(!params.newAuthenticatorAddress.isZero(), "newAuthenticatorAddress cannot be zero")
    assert(
      params.newAuthenticatorInstallCall.calls.length > 0,
      "newAuthenticatorInstallCall must have at least one call",
    )

    const mod = await this.getModuleContract()

    // Build the call sequence that matches recovery_payload.nr::execute_recovery():
    // 1. is_recovery_executable - validates the proposal is ready
    const isExecPayload = await mod.methods.is_recovery_executable(params.recoveryIndex).request()
    const isExecCall = isExecPayload.calls[0]!

    // 2. enable_authenticator - public call on account to enable new module
    const accountContract = await ObsidionAccountContract.at(
      params.account,
      ObsidionAccountContract.artifact,
      this.wallet,
    )
    const enablePayload = await accountContract.methods
      .enable_authenticator(params.newAuthenticatorAddress)
      .request()
    const enableCall = enablePayload.calls[0]!

    // 3. install - private call on new authenticator module to install key/note
    const installCall = params.newAuthenticatorInstallCall.calls[0]!

    // Assemble calls in the order expected by recovery_payload.nr
    const calls: FunctionCall[] = params.setupCall
      ? [params.setupCall, isExecCall, enableCall, installCall]
      : [isExecCall, enableCall, installCall]

    const recoveryPayload = await RecoveryPayload.fromCalls(calls)

    const entrypoint = new ObsidionRecoveryEntrypoint(
      params.account,
      params.chainId,
      params.version,
    )

    // Execute path does not need method-specific capsules; the module validates
    // the proposal using on-chain state from the earlier propose_recovery.
    return await entrypoint.createExecuteRecoveryTxExecutionRequest(
      recoveryPayload.encodedCalls,
      params.gasSettings,
      {
        feePaymentMethodOptions: params.options.feePaymentMethodOptions,
        cancellable: !!params.options.cancellable,
      },
      [], // No auth witnesses needed for execute
      [], // No capsules needed for execute
    )
  }
}
