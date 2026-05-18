import { EventEmitter } from "eventemitter3"
import { ContractService, ContractName } from "@obsidion/contracts"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  Contract,
  ContractBase,
  ContractFunctionInteraction,
  DeployInstantiationOptions,
  DeployMethod,
  DeployOptions,
  type OffchainOutput,
  SendInteractionOptions,
  SimulateInteractionOptions,
  NO_WAIT,
} from "@aztec/aztec.js/contracts"
import { Account } from "@aztec/aztec.js/account"
import {
  ExecutionPayload,
  TxExecutionRequest,
  TxReceipt,
  TxHash,
  TxProfileResult,
} from "@aztec/stdlib/tx"
import { waitForTx } from "@aztec/aztec.js/node"
import { FieldsOf } from "@aztec/foundation/types"
import { TESTNET_TIMEOUT } from "../utils/constants.js"
import { QueueStatus, TransactionProgress } from "@obsidion/core/constants"
import { createAsyncTransaction } from "../utils/helper.js"
import { Fr } from "@aztec/aztec.js/fields"
import { proveTxWithProgress } from "../obsidion/proving-progress-helpers.js"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"
import type { OriginalFlowKind } from "@obsidion/proving-progress"
import type { TeeSigner } from "@oxide/tee/types.js"

/**
 * Base options for all service methods that interact with contracts
 */
export interface BaseServiceMethodOptions {
  /** Options for the send transaction */
  sendOptions?: SendInteractionOptions
  /** If true, profile the transaction before sending (logs gate counts) */
  profile?: boolean
  /**
   * Caller-supplied operation id. When
   * the React-side `usePaymentFlow` mints a fresh op id at Confirm tap, it
   * threads the id through here so `wallet.sendTx` sees it on the merged
   * send options. The wallet's `withProvingScope` then registers the
   * provided id instead of generating one — keeping the synth row's op id
   * in sync with proving-progress events.
   */
  operationId?: string
  /**
   * Original-flow kind. Threaded through
   * `wallet.sendTx`'s `opts.kind` so withdraw / paylink-create flows route
   * their proving-progress events, persisted record, and `cancelled-local`
   * emission with the right discriminator. Defaults to `"send"` at the
   * wallet boundary when omitted.
   */
  kind?: OriginalFlowKind
  /**
   * Optional cancellation predicate. Routers (PaylinkService.claimPaylink,
   * refundPaylink) check this AFTER consumeNote and BEFORE leaf dispatch;
   * if true, throw `makePaylinkPreDispatchAbortError`. Per-flavor leaves do
   * NOT consume this — it is router-only.
   */
  isCancelled?: () => boolean
}

/**
 * Generic method options type that combines base options with method-specific options
 */
export type MethodOptions<T extends object = object> = BaseServiceMethodOptions & T

/**
 * Options for sendAndWaitPayload profiling
 */
export interface SendAndWaitPayloadOptions {
  /** If true, profile the transaction before sending */
  profile?: boolean
  /** The ExecutionPayload to profile (required if profile is true) */
  payloadForProfile?: ExecutionPayload
  /** The 'from' address for profiling */
  profileFrom?: AztecAddress
  /** Optional label for the profile output */
  profileLabel?: string
}

/**
 * Options for sendAndWaitTxRequest
 */
export interface SendAndWaitTxRequestOptions {
  /** If true, profile the transaction before sending */
  profile?: boolean
  /** Optional label for the profile output */
  profileLabel?: string
}
export class ServiceBase extends EventEmitter {
  protected wallet: ObsidionWallet
  protected _lastProfileSteps: { method: string; gateCount: number }[] | undefined = undefined
  /** Delegate whose profile steps are used as fallback when this service has none. */
  protected _profileDelegate: ServiceBase | undefined = undefined

  constructor(wallet: ObsidionWallet) {
    super()
    this.wallet = wallet
  }

  public get lastProfileSteps(): { method: string; gateCount: number }[] | undefined {
    return this._lastProfileSteps ?? this._profileDelegate?.lastProfileSteps
  }
  public emitInit() {
    this.emit("status", QueueStatus.INITIALIZING, TransactionProgress.INITIALIZING)
  }

  public emitProveAndSend() {
    this.emit("status", QueueStatus.PROVING_AND_SENDING, TransactionProgress.PROVING_AND_SENDING)
  }

  public emitMining() {
    this.emit("status", QueueStatus.MINING, TransactionProgress.MINING)
  }

  public emitSuccess(txHash: string) {
    this.emit("status", QueueStatus.SUCCESS, TransactionProgress.SUCCESS, txHash)
  }

  public emitFailed(txHash: string | undefined) {
    this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, txHash)
  }

  /**
   * Get send options, using provided options or falling back to wallet defaults.
   * @param from - The sender address for default options
   * @param options - Optional method options that may contain sendOptions
   * @returns SendInteractionOptions to use for the transaction
   */
  protected async getSendOptions(
    from: AztecAddress,
    options?: BaseServiceMethodOptions,
  ): Promise<SendInteractionOptions> {
    return options?.sendOptions ?? (await this.wallet.getDefaultSendOptions(from))
  }

  /**
   * Internal helper to log profile results as a formatted table.
   * @param executionSteps - The execution steps from the profile result
   * @param label - Label to display in the header (string or array of strings)
   */
  private logProfileResult(
    executionSteps: { functionName: string; gateCount?: number }[],
    label: string | string[],
  ): void {
    let totalGateCount = 0
    const steps: { id: number; method: string; gateCount: number }[] = []

    for (const step of executionSteps) {
      steps.push({
        id: steps.length + 1,
        method: step.functionName,
        gateCount: step.gateCount ?? 0,
      })
      totalGateCount += step.gateCount ?? 0
    }

    // Create table header
    console.log("\n" + "=".repeat(80))
    console.log("EXECUTION PROFILE: ", label)
    console.log("=".repeat(80))

    // Table header
    console.log("┌─────┬──────────────────────────────────────┬─────────────┐")
    console.log("│ ID  │ Method                               │ Gate Count  │")
    console.log("├─────┼──────────────────────────────────────┼─────────────┤")

    // Table rows
    for (const step of steps) {
      const id = step.id.toString().padStart(3)
      const method = step.method.padEnd(36)
      const gateCount = step.gateCount.toString().padStart(11)
      console.log(`│ ${id} │ ${method} │ ${gateCount} │`)
    }

    // Table footer with total
    console.log("├─────┼──────────────────────────────────────┼─────────────┤")
    const totalStr = totalGateCount.toString().padStart(11)
    console.log(`│     │ TOTAL                                │ ${totalStr} │`)
    console.log("└─────┴──────────────────────────────────────┴─────────────┘")
    console.log("=".repeat(80) + "\n")
  }

  /**
   * Profile a contract interaction and log gate counts.
   * This profiles the transaction without actually sending it.
   * @param interaction The contract function interaction or deploy method to profile
   * @param options Simulation options including the 'from' address
   */
  protected async profileInteraction(
    interaction: ContractFunctionInteraction | DeployMethod,
    options: SimulateInteractionOptions,
  ): Promise<{ method: string; gateCount: number }[]> {
    const result: TxProfileResult = await interaction.profile({
      ...options,
      profileMode: "gates",
      skipProofGeneration: true,
    })

    const executionNames = (await interaction.request()).calls.map((call) => call.name)
    this.logProfileResult(result.executionSteps, executionNames)

    const steps = result.executionSteps.map((step) => ({
      method: step.functionName,
      gateCount: step.gateCount ?? 0,
    }))
    this._lastProfileSteps = steps
    return steps
  }

  /**
   * Helper to send a transaction and wait for completion with standardized emit lifecycle.
   * Supports optional profiling before sending the transaction.
   *
   * @param initFn Function that returns the interaction and any extra data { interaction, ...extra }
   * @param buildResult Function that transforms the result after tx is mined (can be async)
   * @param options Optional options including sendOptions and profile flag
   */
  protected sendAndWait<TInit extends { interaction: ContractFunctionInteraction }, TResult>(
    initFn: () => Promise<TInit>,
    buildResult: (
      data: Omit<TInit, "interaction"> & { txHash: string; receipt: TxReceipt } & OffchainOutput,
    ) => TResult | Promise<TResult>,
    options?: BaseServiceMethodOptions,
  ): {
    txPromise: Promise<TResult>
    txHash: Promise<string>
    // adding this for the offchin effects, little bit of duplication with the txhash
    sentTx: Promise<TInit & { txHash: string } & OffchainOutput>
  } {
    return createAsyncTransaction(
      async () => {
        try {
          this.emitProveAndSend()
          const init = await initFn()

          // Profile if requested (capsules from sendOptions must also be available during simulation)
          if (options?.profile && options.sendOptions?.from) {
            const capsules = options.sendOptions?.capsules
            const interactionToProfile = capsules?.length
              ? init.interaction.with({ capsules })
              : init.interaction
            this._lastProfileSteps = await this.profileInteraction(interactionToProfile, {
              from: options.sendOptions.from,
              additionalScopes: options.sendOptions.additionalScopes,
            })
          }

          // Send the transaction (sendOptions must be provided by the service method)
          if (!options?.sendOptions) {
            throw new Error("sendOptions must be provided to sendAndWait")
          }

          // TODO: add simulation and gas estimation

          // //simulate first to check if the transaction is valid
          // try {
          //   const sim = await init.interaction.simulate({
          //     ...options.sendOptions,
          //   })
          //   console.log("sim: ", sim)
          // } catch (error: any) {
          //   console.log("[ServiceBase] SimulationError:", error?.message ?? error)
          //   throw error
          // }

          // Send with NO_WAIT to get txHash immediately
          const { txHash, offchainMessages, offchainEffects } = await init.interaction.send({
            ...options.sendOptions,
            wait: NO_WAIT,
          })

          return {
            ...init,
            txHash: txHash.toString(),
            offchainMessages: offchainMessages,
            offchainEffects: offchainEffects,
          }
        } catch (error) {
          provingProgress.emitReset()
          this.emitFailed(undefined)
          throw error
        }
      },
      async (init) => {
        try {
          this.emitMining()
          // Use waitForTx to wait for the transaction to be mined
          const receipt = await waitForTx(this.wallet.node, TxHash.fromString(init.txHash), {
            timeout: TESTNET_TIMEOUT,
          })
          provingProgress.emitStageComplete(ProvingStage.Mining)
          this.emitSuccess(init.txHash)
          const { interaction, ...rest } = init
          return await buildResult({ ...rest, receipt } as Omit<TInit, "interaction"> & {
            txHash: string
            receipt: TxReceipt
          } & OffchainOutput)
        } catch (error) {
          provingProgress.emitReset()
          this.emitFailed(init.txHash)
          throw error
        }
      },
    )
  }

  /**
   * Helper to drive a `submit()`-style oxide-client flow with the standardized
   * emit lifecycle. Sibling to {@link sendAndWait}: where `sendAndWait` owns
   * dispatch via `interaction.send({ wait: NO_WAIT })` and a separate
   * `waitForTx`, `submitAndWait` delegates the full simulate→TEE-sign→
   * BatchCall.send→wait pipeline to the caller-supplied `submitFn` and
   * arranges the proving-progress + queue-status emits around it.
   *
   * TODO: oxide's `submit()` runs its own internal `BatchCall.send`, bypassing
   * `wallet.sendTx`. As a result, this flow does NOT emit
   * `ProvingStage.Simulating` / `Witgen` / `Proving` events — only `Mining`,
   * which we emit manually below. The `withProvingScope` machinery
   * (parked-prove fast path, post-prove cancel, R18 `pendingTxStore.create`)
   * is likewise bypassed. Pre-dispatch cancel still works because the gate
   * fires in caller methods before `submitFn` runs.
   *
   * To restore parity:
   *   (a) PR `oxide-client` to accept an `interceptor` callback in `submit()`
   *       that owns the final `BatchCall` dispatch — then we route through
   *       `wallet.sendTx` like the rest of the SDK does, OR
   *   (b) Vendor-copy `submit()` inline and split the final
   *       `BatchCall.send({ wait: NO_WAIT })` so we own dispatch ourselves.
   *
   * @param submitFn Caller-supplied function that runs oxide's `submit()` and
   *   returns `{ receipt, ...extra }`. Receipt is from the mined batch tx.
   * @param buildResult Function that transforms `{ receipt, txHash, ...extra }`
   *   into the caller's return shape. `txHash` is `receipt.txHash.toString()`.
   * @param options Optional options including `operationId` (threaded into
   *   `provingProgress.emit*` so `useWithdrawFlow`'s stage-start handler can
   *   patch the storage row's `l2TxHash`) and `sendOptions` (forwarded as
   *   metadata only; `submitAndWait` does not consume them — `submit()` is
   *   expected to receive any equivalent context inside `submitFn`).
   */
  protected submitAndWait<TInit extends { receipt: TxReceipt }, TResult>(
    submitFn: () => Promise<TInit>,
    buildResult: (data: TInit & { txHash: string }) => TResult | Promise<TResult>,
    options?: BaseServiceMethodOptions,
  ): { txPromise: Promise<TResult>; txHash: Promise<string> } {
    return createAsyncTransaction(
      async () => {
        try {
          this.emitProveAndSend()
          // Drive oxide's submit() — handles simulate → TEE sign → BatchCall.send
          // → wait internally and returns the mined receipt.
          const result = await submitFn()
          const txHash = result.receipt.txHash.toString()
          return { ...result, txHash }
        } catch (error) {
          provingProgress.emitReset()
          this.emitFailed(undefined)
          throw error
        }
      },
      async (init) => {
        try {
          // Emit Mining stage-start AFTER submit() returns, so the txHash is
          // available for `useWithdrawFlow`'s stage-start listener to patch
          // onto the WithdrawalRecord. Then immediately mark Mining complete
          // since the receipt is already in hand.
          provingProgress.emitStageStart(ProvingStage.Mining, options?.operationId, init.txHash)
          this.emitMining()
          provingProgress.emitStageComplete(ProvingStage.Mining, options?.operationId)
          this.emitSuccess(init.txHash)
          return await buildResult(init)
        } catch (error) {
          provingProgress.emitReset()
          this.emitFailed(init.txHash)
          throw error
        }
      },
    )
  }

  /**
   * Helper to send an ExecutionPayload and wait for completion with standardized emit lifecycle.
   * Use this when you need to send a merged payload (multiple calls) via an account's entrypoint.
   *
   * Unlike `sendAndWait`, this method expects the caller to provide a function that returns
   * a receipt directly (since the new API waits by default).
   *
   * @param sendFn Function that sends the payload and returns FieldsOf<TxReceipt>
   * @param buildResult Function that transforms the result after tx is mined (can be async)
   * @param options Optional profiling options
   *
   * @example
   * ```typescript
   * const setupPayload = await this.buildSetupPayload(account, token)
   * return this.sendAndWaitPayload(
   *   async () => account.sendPayload(setupPayload, feePaymentMethod),
   *   (receipt) => ({ txHash: receipt.txHash.toString() }),
   *   {
   *     profile: true,
   *     payloadForProfile: setupPayload,
   *     profileFrom: account.getAddress(),
   *     profileLabel: "setup-payload"
   *   }
   * )
   * ```
   */
  protected sendAndWaitPayload<TResult>(
    sendFn: () => Promise<FieldsOf<TxReceipt>>,
    buildResult: (receipt: FieldsOf<TxReceipt>) => TResult | Promise<TResult>,
    options?: SendAndWaitPayloadOptions,
  ): { txPromise: Promise<TResult>; txHash: Promise<string> } {
    return createAsyncTransaction(
      async () => {
        try {
          this.emitProveAndSend()

          // Profile if requested
          if (options?.profile && options?.payloadForProfile && options?.profileFrom) {
            this._lastProfileSteps = await this.profilePayload(
              options.payloadForProfile,
              options.profileFrom,
              options.profileLabel,
            )
          }

          this.emitMining()
          const receipt = await sendFn()
          const txHash = receipt.txHash.toString()
          this.emitSuccess(txHash)

          return { receipt, txHash }
        } catch (error) {
          this.emitFailed(undefined)
          throw error
        }
      },
      async (init) => {
        try {
          return await buildResult(init.receipt)
        } catch (error) {
          this.emitFailed(init.txHash)
          throw error
        }
      },
    )
  }

  /**
   * Profile an ExecutionPayload and log gate counts.
   * Use this for transactions built from merged payloads that go through an account's entrypoint.
   *
   * @param payload - The execution payload to profile
   * @param from - The sender address for profiling context
   * @param label - Optional label for the profile output
   */
  protected async profilePayload(
    payload: ExecutionPayload,
    from: AztecAddress,
    label?: string,
  ): Promise<{ method: string; gateCount: number }[]> {
    const result = await this.wallet.profileTx(payload, {
      from,
      profileMode: "gates",
      skipProofGeneration: true,
    })

    const displayLabel = label ?? payload.calls.map((call) => call.name).join(", ")
    this.logProfileResult(result.executionSteps, displayLabel)

    const steps = result.executionSteps.map((step) => ({
      method: step.functionName,
      gateCount: step.gateCount ?? 0,
    }))
    this._lastProfileSteps = steps
    return steps
  }

  /**
   * Profile a TxExecutionRequest and log gate counts.
   * Use this for transactions built manually (e.g., recovery entrypoints)
   * that don't go through ContractFunctionInteraction.
   *
   * @param txRequest - The transaction execution request to profile
   * @param label - Optional label for the profile output
   */
  protected async profileTxRequest(
    txRequest: TxExecutionRequest,
    label?: string,
  ): Promise<{ method: string; gateCount: number }[]> {
    const result = await this.wallet.pxe.profileTx(txRequest, {
      profileMode: "gates",
      skipProofGeneration: true,
      scopes: [txRequest.origin],
    })

    const displayLabel = label ?? txRequest.functionSelector.toString()
    this.logProfileResult(result.executionSteps, displayLabel)

    const steps = result.executionSteps.map((step) => ({
      method: step.functionName,
      gateCount: step.gateCount ?? 0,
    }))
    this._lastProfileSteps = steps
    return steps
  }

  /**
   * Helper to send a TxExecutionRequest and wait for completion with standardized emit lifecycle.
   * Use this for transactions that are built manually (e.g., recovery entrypoints with auth witnesses
   * and capsules) that don't go through ContractFunctionInteraction.
   *
   * @param buildFn Function that builds and returns the TxExecutionRequest and any extra data
   * @param buildResult Function that transforms the result after tx is mined (can be async)
   * @param options Optional profiling options
   *
   * @example
   * ```typescript
   * return this.sendAndWaitTxRequest(
   *   async () => {
   *     const txRequest = await this.buildProposeRecoveryTxRequest(params)
   *     return { txRequest }
   *   },
   *   ({ txHash }) => ({ txHash }),
   *   { profile: true, profileLabel: "propose-recovery" }
   * )
   * ```
   */
  protected sendAndWaitTxRequest<TInit extends { txRequest: TxExecutionRequest }, TResult>(
    buildFn: () => Promise<TInit>,
    buildResult: (
      data: Omit<TInit, "txRequest"> & { txHash: string; receipt: TxReceipt },
    ) => TResult | Promise<TResult>,
    options?: SendAndWaitTxRequestOptions,
  ): { txPromise: Promise<TResult>; txHash: Promise<string> } {
    return createAsyncTransaction(
      async () => {
        try {
          this.emitProveAndSend()
          const init = await buildFn()

          // Profile if requested
          if (options?.profile) {
            this._lastProfileSteps = await this.profileTxRequest(
              init.txRequest,
              options.profileLabel,
            )
          }

          // Prove the transaction (instrumented with simulating-stage emit)
          const provenTx = await proveTxWithProgress(this.wallet.pxe, init.txRequest, {
            scopes: [init.txRequest.origin],
            senderForTags: init.txRequest.origin,
          })
          const tx = provenTx.toTx()

          // Send the transaction (mining-stage emit lands here, before node.sendTx)
          provingProgress.emitStageStart(ProvingStage.Mining)
          await this.wallet.node.sendTx(await tx)
          const txHash = (await tx).getTxHash().toString()

          return { ...init, txHash }
        } catch (error) {
          provingProgress.emitReset()
          this.emitFailed(undefined)
          throw error
        }
      },
      async (init) => {
        try {
          this.emitMining()
          // Use waitForTx to wait for the transaction to be mined
          const receipt = await waitForTx(this.wallet.node, TxHash.fromString(init.txHash), {
            timeout: TESTNET_TIMEOUT,
          })
          provingProgress.emitStageComplete(ProvingStage.Mining)
          this.emitSuccess(init.txHash)
          const { txRequest, ...rest } = init
          return await buildResult({ ...rest, receipt } as Omit<TInit, "txRequest"> & {
            txHash: string
            receipt: TxReceipt
          })
        } catch (error) {
          provingProgress.emitReset()
          this.emitFailed(init.txHash)
          throw error
        }
      },
    )
  }
}

export abstract class ServiceContractBase extends ServiceBase {
  private static registrationPromises: Map<ContractName, Promise<void>> = new Map()

  protected contractService: ContractService
  private deploymentInProgress: Promise<ContractBase | undefined> | null = null
  protected contractAddress: AztecAddress | undefined
  protected contractName: ContractName
  protected contract: ContractBase | undefined
  protected deployer?: Account
  /**
   * Optional TEE signer for services that drive oxide's `submit()` /
   * `withdrawPublished()` flows. Services that don't need it (Paylink,
   * IdentityRegistry, ...) leave it undefined; calling {@link getTeeSigner}
   * on a service without a wired signer throws.
   */
  private _teeSigner?: TeeSigner

  constructor(
    contractName: ContractName,
    wallet: ObsidionWallet,
    contractAddress?: AztecAddress,
    deployer?: Account,
    contractService?: ContractService,
    teeSigner?: TeeSigner,
  ) {
    super(wallet)
    this.contractService = contractService ?? ContractService.getInstance()
    this.contractName = contractName
    this.contractAddress = contractAddress
    this.deployer = deployer
    this._teeSigner = teeSigner

    this.registerContract()
  }

  /**
   * Inject or replace the TEE signer post-construction. Mirrors the relayer
   * `BridgeService.setTeeSigner` pattern — useful when the bridge context
   * (l1Portal / l2Bridge addresses) is only known after the L2 bridge has
   * been deployed and the signer needs to be reified with it.
   */
  public setTeeSigner(teeSigner: TeeSigner): void {
    this._teeSigner = teeSigner
  }

  /**
   * Returns the wired TEE signer, throwing a clear error if none was passed
   * at construction or via {@link setTeeSigner}. Service methods that route
   * through oxide's `submit()` call this; methods that don't need a signer
   * never touch it.
   */
  protected getTeeSigner(): TeeSigner {
    if (!this._teeSigner) {
      throw new Error(
        `[${this.constructor.name}] TEE signer not wired. Pass \`teeSigner\` to the constructor / static \`create(...)\` or call \`setTeeSigner(...)\` before invoking a flow that requires oxide's submit().`,
      )
    }
    return this._teeSigner
  }

  protected getDeployer(): AztecAddress {
    if (!this.deployer) {
      throw new Error("Deployer not initialized")
    }
    return this.deployer.getAddress()
  }

  private registerContract(): void {
    if (ServiceContractBase.registrationPromises.has(this.contractName)) {
      return
    }

    const promise = this.contractService
      .registerContractWithName(this.contractName)
      .catch((error) => {
        console.error(`Error registering contract ${this.contractName}:`, error)
        ServiceContractBase.registrationPromises.delete(this.contractName)
      })

    ServiceContractBase.registrationPromises.set(this.contractName, promise)
  }

  protected async ensureContractsRegistered(): Promise<void> {
    const promise = ServiceContractBase.registrationPromises.get(this.contractName)
    if (promise) {
      await promise
    }
  }

  public async getContractAddress(): Promise<AztecAddress> {
    if (this.contractAddress) {
      return this.contractAddress
    }

    if (!this.contractAddress) {
      this.contractAddress = await this.contractService.getContractAddress(this.contractName)
      if (!this.contractAddress) {
        throw new Error(`Contract address not found for contract ${this.contractName}`)
      }
    }
    return this.contractAddress
  }

  protected async getContract(address?: AztecAddress): Promise<ContractBase> {
    if (this.contract) {
      await this.ensureContractsRegistered()
      return this.contract
    }

    let contract: ContractBase
    if (address) {
      contract = await this.contractService.getContractWithArtifactAndAddress(
        address,
        this.wallet,
        await this.contractService.getArtifactForContract(this.contractName),
      )
    } else {
      contract = await this.contractService.getContract(this.contractName, this.wallet)
    }

    if (!contract) {
      throw new Error(`Failed to get contract ${this.contractName}`)
    }

    this.contract = contract

    await this.ensureContractsRegistered()
    return contract
  }

  protected async deployContract(
    args: any[],
    options?: DeployOptions,
    instantiation?: DeployInstantiationOptions,
  ): Promise<ContractBase | undefined> {
    if (this.deploymentInProgress) {
      console.log(`Deployment for contract ${this.contractName} already in progress, waiting...`)
      return this.deploymentInProgress
    }

    this.deploymentInProgress = this.deployContractInternal(args, options, instantiation)

    return await this.deploymentInProgress
  }

  private async deployContractInternal(
    args: any[],
    options?: DeployOptions,
    instantiation?: DeployInstantiationOptions,
  ): Promise<ContractBase | undefined> {
    console.debug(`deploying contract ${this.contractName}...`)

    try {
      const artifact = await this.contractService.getArtifactForContract(this.contractName)

      const defaultOptions = options
        ? options
        : await this.wallet.getDefaultSendOptions(this.getDeployer())

      // Update internal address and store in ContractService
      const deployed = await Contract.deploy(
        this.wallet,
        artifact,
        args,
        undefined,
        instantiation,
      ).send(defaultOptions)
      this.contract = deployed.contract
      this.contractAddress = this.contract.address

      await this.contractService.setContractAddress(this.contractName, this.contract.address)

      return this.contract
    } catch (error) {
      console.error(`Error deploying contract ${this.contractName}:`, error)
      throw error
    } finally {
      this.deploymentInProgress = null
    }
  }
}
