import { EventEmitter } from "eventemitter3"
import { ContractService } from "./contractService/ContractService.js"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractName } from "./contractService/types.js"
import { Contract, ContractBase, DeployOptions, SentTx } from "@aztec/aztec.js/contracts"
import { BaseAccount } from "@aztec/aztec.js/account"
import { TxReceipt } from "@aztec/stdlib/tx"
import { TESTNET_TIMEOUT } from "../utils/constants.js"
import { QueueStatus, TransactionProgress } from "../utils/enums.js"
import { createAsyncTransaction } from "../utils/helper.js"

export class ServiceEmitter extends EventEmitter {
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
   * Helper to send a transaction and wait for completion with standardized emit lifecycle.
   * @param initFn Function that sends the tx and returns { tx, ...extra }
   * @param buildResult Function that transforms the result after tx is mined (can be async)
   */
  protected sendAndWait<TInit extends { tx: SentTx }, TResult>(
    initFn: () => Promise<TInit>,
    buildResult: (
      data: Omit<TInit, "tx"> & { txHash: string; receipt: TxReceipt },
    ) => TResult | Promise<TResult>,
  ): { txPromise: Promise<TResult>; txHash: Promise<string> } {
    return createAsyncTransaction(
      async () => {
        try {
          this.emitProveAndSend()
          const init = await initFn()
          const txHash = (await init.tx.getTxHash()).toString()
          return { ...init, txHash }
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
          const { tx, ...rest } = init
          return await buildResult({ ...rest, receipt } as Omit<TInit, "tx"> & {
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

export abstract class ServiceBase extends ServiceEmitter {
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
    if (ServiceBase.registrationPromises.has(this.contractName)) {
      return
    }

    const promise = this.contractService
      .registerContractWithName(this.contractName)
      .catch((error) => {
        console.error(`Error registering contract ${this.contractName}:`, error)
        ServiceBase.registrationPromises.delete(this.contractName)
      })

    ServiceBase.registrationPromises.set(this.contractName, promise)
  }

  protected async ensureContractsRegistered(): Promise<void> {
    const promise = ServiceBase.registrationPromises.get(this.contractName)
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

      console.log("defaultOptions", defaultOptions)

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
