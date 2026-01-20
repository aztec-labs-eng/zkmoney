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
  SendInteractionOptions,
  SentTx,
  SimulateInteractionOptions,
} from "@aztec/aztec.js/contracts"
import { BaseAccount } from "@aztec/aztec.js/account"
import { TxReceipt } from "@aztec/stdlib/tx"
import { TESTNET_TIMEOUT } from "../utils/constants.js"
import { QueueStatus, TransactionProgress } from "../utils/enums.js"
import { createAsyncTransaction } from "../utils/helper.js"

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

export class ServiceBase extends EventEmitter {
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

    let totalGateCount = 0
    const steps: { id: number; method: string; gateCount: number }[] = []

    for (const step of result.executionSteps) {
      steps.push({
        id: steps.length + 1,
        method: step.functionName,
        gateCount: step.gateCount ?? 0,
      })
      totalGateCount += step.gateCount ?? 0
    }

    // Create table header
    console.log("\n" + "=".repeat(80))
    console.log("EXECUTION PROFILE: ", executionNames)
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
          const tx = init.interaction.send(options.sendOptions)
          const txHash = (await tx.getTxHash()).toString()
          return { ...init, tx, txHash }
        } catch (error) {
          this.emitFailed(undefined)
          throw error
        }
      },
      async (init) => {
        try {
          this.emitMining()
          const receipt = await init.tx.wait({ timeout: TESTNET_TIMEOUT })
          this.emitSuccess(init.txHash)
          const { interaction, tx, ...rest } = init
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
}

export abstract class ServiceContractBase extends ServiceBase {
  private static registrationPromises: Map<ContractName, Promise<void>> = new Map()

  protected contractService: ContractService = ContractService.getInstance()
  protected wallet: ObsidionWallet
  private deploymentInProgress: Promise<ContractBase | undefined> | null = null
  protected contractAddress: AztecAddress | undefined
  protected contractName: ContractName
  protected contract: ContractBase | undefined

  constructor(contractName: ContractName, wallet: ObsidionWallet, contractAddress?: AztecAddress) {
    super()
    this.contractName = contractName
    this.wallet = wallet
    this.contractAddress = contractAddress

    this.registerContract()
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
    deployer: BaseAccount,
    args: any[],
    options?: DeployOptions,
  ): Promise<ContractBase | undefined> {
    if (this.deploymentInProgress) {
      console.log(`Deployment for contract ${this.contractName} already in progress, waiting...`)
      return this.deploymentInProgress
    }

    this.deploymentInProgress = this.deployContractInternal(deployer, args, options)

    return await this.deploymentInProgress
  }

  private async deployContractInternal(
    deployer: BaseAccount,
    args: any[],
    options?: DeployOptions,
  ): Promise<ContractBase | undefined> {
    console.debug(`deploying contract ${this.contractName}...`)

    try {
      const artifact = await this.contractService.getArtifactForContract(this.contractName)

      console.log("options", options)
      const defaultOptions = options
        ? options
        : await this.wallet.getDefaultSendOptions(deployer.getAddress())

      // Update internal address and store in ContractService
      const deployed = await Contract.deploy(this.wallet, artifact, args)
        .send(defaultOptions)
        .deployed({
          timeout: TESTNET_TIMEOUT,
        })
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
