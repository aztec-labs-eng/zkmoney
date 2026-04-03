// Server-side admin operations for the Email Registry contract.
// Only the backend should instantiate this — handles deployment, JWK/AUD management.

import { Account } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { Contract } from "@aztec/aztec.js/contracts"
import { ObsidionWallet } from "../../../../aztec-contracts/src/obsidion/ObsidionWallet.js"
import { ObsidionWalletTest } from "../../../../aztec-contracts/src/obsidion/ObsidionWalletTest.js"
import { ContractService } from "../../../../aztec-contracts/src/services/contractService/ContractService.js"
import { DEFAULT_CONTRACTS } from "../../../../aztec-contracts/src/services/contractService/constants.js"
import { EmailRegistryContract } from "../../../../aztec-contracts/src/artifacts/EmailRegistry.js"
import { processAud } from "../../../../aztec-contracts/src/email/utils.js"

let contractRegistrationInProgress = false

export class EmailRegistryServer {
  private wallet: ObsidionWallet | ObsidionWalletTest
  private admin: Account
  private contractRegistrationPromise: Promise<void> | null = null
  private contractService: ContractService
  private emailRegistryContract: EmailRegistryContract | undefined
  public emailRegistryAddress: AztecAddress | undefined
  public networkId: string

  constructor(
    wallet: ObsidionWallet | ObsidionWalletTest,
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
          .catch((error) => {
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

  public async addJWK(jwkId: bigint, options?: SendInteractionOptions) {
    try {
      const emailRegistry = await this.getEmailRegistry()

      await emailRegistry
        .withWallet(this.wallet)
        .methods.add_jwk(jwkId)
        .send({ from: this.admin.getAddress(), ...options })

      console.log("JWK added to contract", jwkId.toString())
    } catch (error) {
      console.error("Error adding JWK to contract:", error)
    }
  }

  public async removeJWK(jwkId: bigint, options?: SendInteractionOptions): Promise<void> {
    try {
      const emailRegistry = await this.getEmailRegistry()

      await emailRegistry
        .withWallet(this.wallet)
        .methods.remove_jwk(jwkId)
        .send({ from: this.admin.getAddress(), ...options })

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
        .is_aud_allowed(audHash)
        .simulate({ from: this.admin.getAddress() })
      if (isAudInContract) {
        console.log("Aud already in contract")
        return
      }

      await emailRegistry.methods
        .add_aud(audHash)
        .send({ from: this.admin.getAddress(), ...options })
      console.log("Aud added to contract")
    } catch (error) {
      console.error("Error adding aud to contract:", error)
    }
  }

  public async removeAudFromContract(aud: string) {
    const emailRegistry = await this.getEmailRegistry()
    const audHash = processAud(aud)

    try {
      await emailRegistry.methods.remove_aud(audHash).send({ from: this.admin.getAddress() })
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

    const sendOptions = options ?? await this.wallet.getDefaultSendOptions(this.admin.getAddress())

    const deployed = await Contract.deploy(this.wallet, artifact, [this.admin.getAddress()]).send(sendOptions)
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
