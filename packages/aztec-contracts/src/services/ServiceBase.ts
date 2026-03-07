import { EventEmitter } from "eventemitter3"
import { ContractService } from "./contractService/ContractService.js"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractName } from "./contractService/types.js"
import {
  Contract,
  ContractBase,
  ContractFunctionInteraction,
  DeployMethod,
  DeployOptions,
  getContractClassFromArtifact,
  SendInteractionOptions,
  SimulateInteractionOptions,
  NO_WAIT,
} from "@aztec/aztec.js/contracts"
import { Account } from "@aztec/aztec.js/account"
import { ExecutionPayload, TxExecutionRequest, TxReceipt, TxHash } from "@aztec/stdlib/tx"
import { waitForTx } from "@aztec/aztec.js/node"
import { FieldsOf } from "@aztec/foundation/types"
import { TESTNET_TIMEOUT } from "../utils/constants.js"
import { QueueStatus, TransactionProgress } from "../utils/enums.js"
import { createAsyncTransaction } from "../utils/helper.js"
import { Fr } from "@aztec/aztec.js/fields"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { deriveKeys } from "@aztec/stdlib/keys"
import {
  computeContractAddressFromInstance,
  ContractInstance,
  ContractInstanceWithAddress,
} from "@aztec/stdlib/contract"

/**
 * Shared interface for all paylink claim services (email, zkPassport, twitter).
 * Enables PaylinkService to route claims without `as any` casts.
 */
export interface ClaimService {
  claimPayment(
    contractInstance: ContractBase,
    tokenAddress: AztecAddress,
    proof: unknown,
    recipient: Account,
    options?: MethodOptions,
    bridgeParams?: unknown,
  ): Promise<ClaimTransactionResult>
  contractAddress?: AztecAddress
}

export type ClaimTransactionResult = {
  txPromise: Promise<{ txHash: string; receipt: TxReceipt }>
  txHash: Promise<string>
}

/**
 * Base options for all service methods that interact with contracts
 */
export interface BaseServiceMethodOptions {
  /** Options for the send transaction */
  sendOptions?: SendInteractionOptions
  /** If true, profile the transaction before sending (logs gate counts) */
  profile?: boolean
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

  constructor(wallet: ObsidionWallet) {
    super()
    this.wallet = wallet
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
  ): Promise<void> {
    const result = await interaction.profile({
      ...options,
      profileMode: "gates",
      skipProofGeneration: true,
    })

    const executionNames = (await interaction.request()).calls.map((call) => call.name)
    this.logProfileResult(result.executionSteps, executionNames)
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
      data: Omit<TInit, "interaction"> & { txHash: string; receipt: TxReceipt },
    ) => TResult | Promise<TResult>,
    options?: BaseServiceMethodOptions,
  ): { txPromise: Promise<TResult>; txHash: Promise<string> } {
    return createAsyncTransaction(
      async () => {
        try {
          this.emitProveAndSend()
          const init = await initFn()

          // Profile if requested
          if (options?.profile && options.sendOptions?.from) {
            await this.profileInteraction(init.interaction, { from: options.sendOptions.from })
          }

          // Send the transaction (sendOptions must be provided by the service method)
          if (!options?.sendOptions) {
            throw new Error("sendOptions must be provided to sendAndWait")
          }

          // Send with NO_WAIT to get txHash immediately
          const txHash = await init.interaction.send({
            ...options.sendOptions,
            wait: NO_WAIT,
          })

          return { ...init, txHash: txHash.toString() }
        } catch (error) {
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
          this.emitSuccess(init.txHash)
          const { interaction, ...rest } = init
          return await buildResult({ ...rest, receipt } as Omit<TInit, "interaction"> & {
            txHash: string
            receipt: TxReceipt
          })
        } catch (error) {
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
            await this.profilePayload(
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
  ): Promise<void> {
    const result = await this.wallet.profileTx(payload, {
      from,
      profileMode: "gates",
      skipProofGeneration: true,
    })

    const displayLabel = label ?? payload.calls.map((call) => call.name).join(", ")
    this.logProfileResult(result.executionSteps, displayLabel)
  }

  /**
   * Profile a TxExecutionRequest and log gate counts.
   * Use this for transactions built manually (e.g., recovery entrypoints)
   * that don't go through ContractFunctionInteraction.
   *
   * @param txRequest - The transaction execution request to profile
   * @param label - Optional label for the profile output
   */
  protected async profileTxRequest(txRequest: TxExecutionRequest, label?: string): Promise<void> {
    const result = await this.wallet.pxe.profileTx(txRequest, {
      profileMode: "gates",
      skipProofGeneration: true,
      scopes: [txRequest.origin],
    })

    const displayLabel = label ?? txRequest.functionSelector.toString()
    this.logProfileResult(result.executionSteps, displayLabel)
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
            await this.profileTxRequest(init.txRequest, options.profileLabel)
          }

          // Prove the transaction
          const provenTx = await this.wallet.pxe.proveTx(init.txRequest, [init.txRequest.origin])
          const tx = provenTx.toTx()

          // Send the transaction
          await this.wallet.node.sendTx(await tx)
          const txHash = (await tx).getTxHash().toString()

          return { ...init, txHash }
        } catch (error) {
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
          this.emitSuccess(init.txHash)
          const { txRequest, ...rest } = init
          return await buildResult({ ...rest, receipt } as Omit<TInit, "txRequest"> & {
            txHash: string
            receipt: TxReceipt
          })
        } catch (error) {
          this.emitFailed(init.txHash)
          throw error
        }
      },
    )
  }

  /**
   * Register a paylink contract instance using initHash and classID
   * This works for both deployed and non-deployed contracts
   *
   * @param secret - The contract secret (Fr)
   * @param initHash - The initialization hash (Fr)
   * @param classID - The contract class ID (Fr)
   * @param artifact - The contract artifact
   * @returns Promise resolving to the contract address
   */
  protected async registerPaylinkContract(
    secret: Fr,
    initHash: Fr,
    artifact: ContractArtifact,
  ): Promise<AztecAddress> {
    // Derive public keys from secret
    const publicKeys = (await deriveKeys(secret)).publicKeys
    const classID = (await getContractClassFromArtifact(artifact)).id // TODO: can hard code this is probs inefficient

    // Manually construct the contract instance
    const preInstance: ContractInstance = {
      currentContractClassId: classID,
      originalContractClassId: classID,
      initializationHash: initHash,
      publicKeys: publicKeys,
      salt: new Fr(0n),
      deployer: AztecAddress.ZERO,
      version: 1,
    }
    const address = await computeContractAddressFromInstance(preInstance)

    const instance: ContractInstanceWithAddress = {
      ...preInstance,
      address: address,
    }

    // Register contract with PXE
    await this.wallet.registerContract(instance, artifact, secret)

    return instance.address
  }
}

export abstract class ServiceContractBase extends ServiceBase {
  private static registrationPromises: Map<ContractName, Promise<void>> = new Map()

  protected contractService: ContractService = ContractService.getInstance()
  private deploymentInProgress: Promise<ContractBase | undefined> | null = null
  protected contractAddress: AztecAddress | undefined
  protected contractName: ContractName
  protected contract: ContractBase | undefined
  protected deployer?: Account

  constructor(
    contractName: ContractName,
    wallet: ObsidionWallet,
    contractAddress?: AztecAddress,
    deployer?: Account,
  ) {
    super(wallet)
    this.contractName = contractName
    this.contractAddress = contractAddress
    this.deployer = deployer

    this.registerContract()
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
  ): Promise<ContractBase | undefined> {
    if (this.deploymentInProgress) {
      console.log(`Deployment for contract ${this.contractName} already in progress, waiting...`)
      return this.deploymentInProgress
    }

    this.deploymentInProgress = this.deployContractInternal(args, options)

    return await this.deploymentInProgress
  }

  private async deployContractInternal(
    args: any[],
    options?: DeployOptions,
  ): Promise<ContractBase | undefined> {
    console.debug(`deploying contract ${this.contractName}...`)

    try {
      const artifact = await this.contractService.getArtifactForContract(this.contractName)

      const defaultOptions = options
        ? options
        : await this.wallet.getDefaultSendOptions(this.getDeployer())

      // Update internal address and store in ContractService
      const deployed = await Contract.deploy(this.wallet, artifact, args).send(defaultOptions)
      this.contractAddress = deployed.address
      this.contract = deployed

      await this.contractService.setContractAddress(this.contractName, deployed.address)

      return deployed
    } catch (error) {
      console.error(`Error deploying contract ${this.contractName}:`, error)
      throw error
    } finally {
      this.deploymentInProgress = null
    }
  }
}
