import { EventEmitter } from "eventemitter3"
import { ContractService } from "./contractService/ContractService.js"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractName } from "./contractService/types.js"
import { Contract, ContractBase, DeployOptions } from "@aztec/aztec.js/contracts"
import { BaseAccount } from "@aztec/aztec.js/account"
import { TESTNET_TIMEOUT } from "../utils/constants.js"
import { assert } from "ts-essentials"
import { QueueStatus, TransactionProgress } from "../utils/enums.js"

export abstract class ServiceBase extends EventEmitter {
  protected contractService: ContractService = ContractService.getInstance()
  protected wallet: ObsidionWallet
  private deploymentInProgress: Promise<ContractBase | undefined> | null = null
  private contractRegistrationPromise: Promise<void> | null = null
  private contractAddress: AztecAddress | undefined
  private contractName: ContractName
  private contract: ContractBase | undefined

  constructor(contractName: ContractName, wallet: ObsidionWallet, contractAddress?: AztecAddress) {
    super()
    this.contractName = contractName
    this.wallet = wallet
    this.contractAddress = contractAddress

    this.registerContract()
  }

  private async registerContract(): Promise<void> {
    try {
      this.contractRegistrationPromise = this.contractService
        .registerContractWithName(this.contractName)
        .catch((error) => {
          console.error(`Error registering contract ${this.contractName}:`, error)
        })
    } catch (error) {
      console.error("Error getting ContractService instance:", error)
      throw error
    }
  }

  protected async ensureContractsRegistered(): Promise<void> {
    if (this.contractRegistrationPromise) {
      await this.contractRegistrationPromise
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

  public async getContract(address?: AztecAddress): Promise<ContractBase> {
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
      const defaultOptions = options
        ? options
        : await this.wallet.getDefaultPaymentOptions(deployer.getAddress(), true)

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

  public async emitInit() {
    this.emit("status", QueueStatus.INITIALIZING, TransactionProgress.INITIALIZING)
  }

  public async emitSimulating() {
    this.emit("status", QueueStatus.SIMULATING, TransactionProgress.SIMULATING)
  }

  public async emitProveAndSend() {
    this.emit("status", QueueStatus.PROVING_AND_SENDING, TransactionProgress.MINING)
  }

  public async emitMining() {
    this.emit("status", QueueStatus.MINING, TransactionProgress.MINING)
  }

  public async emitSuccess(txHash: string) {
    this.emit("status", QueueStatus.SUCCESS, TransactionProgress.SUCCESS, txHash)
  }

  public async emitFailed(txHash: string | undefined) {
    this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, txHash)
  }
}
