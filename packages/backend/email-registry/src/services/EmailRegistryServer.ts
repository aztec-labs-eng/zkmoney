// Server-side admin operations for the Email Registry contract.
// Only the backend should instantiate this — handles deployment, JWK/AUD management.

import type { Account } from "@aztec/aztec.js/account"
import type { Wallet } from "@aztec/aztec.js/wallet"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { Contract } from "@aztec/aztec.js/contracts"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  EmailRegistryContract,
  processAud,
} from "@obsidion/sdk"
// import { ObsidionWalletBackend } from "@obsidion/sdk/backend"

let contractRegistrationInProgress = false

export class EmailRegistryServer {
  private wallet: Wallet
  private admin: Account
  private contractRegistrationPromise: Promise<void> | null = null
  private contractService: ContractService
  private emailRegistryContract: EmailRegistryContract | undefined
  public emailRegistryAddress: AztecAddress | undefined
  public networkId: string

  constructor(
    wallet: Wallet,
    admin: Account,
    networkId: string,
    contractService?: ContractService,
  ) {
    this.wallet = wallet
    this.admin = admin
    this.contractService = contractService ? contractService : ContractService.getInstance()
    this.networkId = networkId
    try {
      if (!contractRegistrationInProgress) {
        contractRegistrationInProgress = true
        this.contractRegistrationPromise = this.contractService
          .registerContractWithName(DEFAULT_CONTRACTS.emailRegistry)
          .catch((error: any) => {
            console.error("Error registering email registry contract:", error)
          })
      }
    } catch (error) {
      console.error("Error getting ContractService instance:", error)
    }
  }

  private async ensureContractsRegistered(): Promise<void> {
    if (this.contractRegistrationPromise) {
      await this.contractRegistrationPromise
    }
  }

  public async getEmailRegistry(): Promise<EmailRegistryContract> {
    if (this.emailRegistryContract) {
      await this.ensureContractsRegistered()
      return this.emailRegistryContract
    }

    const contract = (await this.contractService.getContract(
      DEFAULT_CONTRACTS.emailRegistry,
      this.wallet,
    )) as EmailRegistryContract
    if (!contract) {
      throw new Error("Failed to get EmailRegistryContract")
    }

    this.emailRegistryContract = contract

    await this.ensureContractsRegistered()
    return this.emailRegistryContract
  }

  public async simulatePublicIsValidJwk(jwkId: bigint): Promise<boolean> {
    const emailRegistry = await this.getEmailRegistry()
    const { result } = await emailRegistry.methods
      .is_valid_jwk(jwkId)
      .simulate({ from: this.admin.getAddress() })
    return result
  }

  private async getSendOptions(options?: SendInteractionOptions): Promise<SendInteractionOptions> {
    return options ?? (await (this.wallet as any).getDefaultSendOptions(this.admin.getAddress()))
  }

  public async addJWK(jwkId: bigint, options?: SendInteractionOptions) {
    try {
      const emailRegistry = await this.getEmailRegistry()
      const sendOptions = await this.getSendOptions(options)

      await emailRegistry.withWallet(this.wallet).methods.add_jwk(jwkId).send(sendOptions)

      console.log("JWK added to contract", jwkId.toString())
    } catch (error) {
      console.error("Error adding JWK to contract:", error)
    }
  }

  public async removeJWK(jwkId: bigint, options?: SendInteractionOptions): Promise<void> {
    try {
      const emailRegistry = await this.getEmailRegistry()
      const sendOptions = await this.getSendOptions(options)

      await emailRegistry.withWallet(this.wallet).methods.remove_jwk(jwkId).send(sendOptions)

      console.log(`Removed JWK ID: ${jwkId.toString()}`)
    } catch (error) {
      console.error("Error removing JWK ID from contract:", error)
    }
  }

  public async addAudToContract(aud: string, options?: SendInteractionOptions) {
    console.log("addAudToContract...")
    const audHash = processAud(aud)
    const emailRegistry = await this.getEmailRegistry()

    try {
      const { result: isAudInContract } = await emailRegistry.methods
        .is_aud_allowed(BigInt(audHash))
        .simulate({ from: this.admin.getAddress() })
      if (isAudInContract) {
        console.log("Aud already in contract")
        return
      }

      const sendOptions = await this.getSendOptions(options)
      await emailRegistry.methods.add_aud(BigInt(audHash)).send(sendOptions)
      console.log("Aud added to contract")
    } catch (error) {
      console.error("Error adding aud to contract:", error)
    }
  }

  public async removeAudFromContract(aud: string, options?: SendInteractionOptions) {
    const emailRegistry = await this.getEmailRegistry()
    const audHash = processAud(aud)

    try {
      const sendOptions = await this.getSendOptions(options)
      await emailRegistry.methods.remove_aud(BigInt(audHash)).send(sendOptions)
      console.log("Aud removed from contract")
    } catch (error) {
      console.error("Error removing aud from contract:", error)
    }
  }

  async deployEmailRegistry(options?: SendInteractionOptions): Promise<EmailRegistryContract> {
    console.log("Deploying new registry contract...")

    const artifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.emailRegistry,
    )

    const sendOptions =
      options ?? (await (this.wallet as any).getDefaultSendOptions(this.admin.getAddress()))

    const deployed = await Contract.deploy(this.wallet, artifact, [this.admin.getAddress()]).send(
      sendOptions,
    )
    const contract = deployed.contract as EmailRegistryContract

    this.emailRegistryAddress = contract.address
    await this.contractService.setContractAddress(DEFAULT_CONTRACTS.emailRegistry, contract.address)

    this.emailRegistryContract = contract
    return contract
  }

  async deployEmailRegistryAndInitialize(aud: string, options?: SendInteractionOptions) {
    console.log("Deploying and initializing Email Registry contract...")
    const emailRegistry = await this.deployEmailRegistry(options)
    this.emailRegistryAddress = emailRegistry.address

    console.log("Adding audience to contract...")
    await this.addAudToContract(aud, options)

    return emailRegistry
  }
}
