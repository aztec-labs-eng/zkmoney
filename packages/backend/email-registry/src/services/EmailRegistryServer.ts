// This class is all of the methods needed for email registry that we dont want exposed to the client.

import { BaseAccount } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { ObsidionWallet } from "../../../../aztec-contracts/src/obsidion/ObsidionWallet.js"
import { ObsidionWalletTest } from "../../../../aztec-contracts/src/obsidion/ObsidionWalletTest.js"
import { ContractService } from "../../../../aztec-contracts/src/services/contractService/ContractService.js"
import { DEFAULT_CONTRACTS } from "../../../../aztec-contracts/src/services/contractService/constants.js"
import { EmailRegistryContract } from "../../../../aztec-contracts/src/artifacts/EmailRegistry.js"
import { processAud } from "../../../../aztec-contracts/src/email/utils.js"
import { TESTNET_TIMEOUT } from "../../../../aztec-contracts/src/utils/constants.js"

// This will include the admin functions, such as deployment, updating the contract, adding and removing JWKs / AUDs.

// The issue with the current register email is that we will simulate whether the JWK is valid or not,
// The client should not have to worry about this.

// I suppose the reason we have the store of the keys in the DB is to know which
// ones to remove, otherwise you would not know how to access them,

let contractRegistrationInProgress = false

export class EmailRegistryServer {
  // private emailRegistryStoreServer: EmailRegistryStoreServer
  private wallet: ObsidionWallet | ObsidionWalletTest // This will be the backend wallet
  private admin: BaseAccount
  private contractRegistrationPromise: Promise<void> | null = null
  private contractService: ContractService
  private emailRegistryContract: EmailRegistryContract | undefined
  public emailRegistryAddress: AztecAddress | undefined
  public networkId: string

  /**
   * @param wallet - The wallet to use for the email registry
   * @param admin - The admin account to use for the email registry
   * @param networkId - The network ID to use for the email registry
   */

  constructor(
    wallet: ObsidionWallet | ObsidionWalletTest,
    admin: BaseAccount,
    networkId: string,
    contractService?: ContractService,
  ) {
    this.wallet = wallet
    this.admin = admin
    this.contractService = contractService ? contractService : ContractService.getInstance()
    this.networkId = networkId
    //try to get ContractService singleton Instance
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

  // this is what needs to be checked with the cache control header etc.

  public async simulatePublicIsValidJwk(jwkId: bigint): Promise<boolean> {
    const emailRegistry = await this.getEmailRegistry()
    const valid = await emailRegistry.methods
      .is_valid_jwk(jwkId)
      .simulate({ from: this.admin.getAddress() })
    return valid
  }

  public async addJWK(jwkId: bigint, options?: SendInteractionOptions) {
    try {
      const emailRegistry = await this.getEmailRegistry()

      const tx = emailRegistry
        .withWallet(this.wallet)
        .methods.add_jwk(jwkId)
        .send({ from: this.admin.getAddress(), ...options })

      await tx.wait({
        timeout: TESTNET_TIMEOUT,
      })

      console.log("JWK added to contract", jwkId.toString())
    } catch (error) {
      console.error("Error adding JWK to contract:", error)
    }
  }

  public async removeJWK(jwkId: bigint, options?: SendInteractionOptions): Promise<void> {
    try {
      const emailRegistry = await this.getEmailRegistry()

      const tx = emailRegistry
        .withWallet(this.wallet)
        .methods.remove_jwk(jwkId)
        .send({ from: this.admin.getAddress(), ...options })

      await tx.wait({
        timeout: TESTNET_TIMEOUT,
      })
      console.log(`Removed JWK ID: ${jwkId.toString()}`)
    } catch (error) {
      console.error("Error removing JWK ID from contract:", error)
    }
  }

  /**
   * @param aud - The audience to add to the contract, (the client id from the jwt provider)
   * @param options - The options to use for the transaction
   */
  public async addAudToContract(aud: string, options?: SendInteractionOptions) {
    console.log("addAudToContract...")
    //check if aud is already in the contract
    const audHash = processAud(aud)
    const emailRegistry = await this.getEmailRegistry()

    try {
      const isAudInContract = await emailRegistry.methods
        .is_aud_allowed(audHash)
        .simulate({ from: this.admin.getAddress() })
      if (isAudInContract) {
        console.log("Aud already in contract")
        return
      }

      const tx = emailRegistry.methods
        .add_aud(audHash)
        .send({ from: this.admin.getAddress(), ...options })
      await tx.wait({
        timeout: TESTNET_TIMEOUT,
      })
      console.log("Aud added to contract")
    } catch (error) {
      console.error("Error adding aud to contract:", error)
    }
  }

  public async removeAudFromContract(aud: string) {
    const emailRegistry = await this.getEmailRegistry()
    const audHash = processAud(aud)

    try {
      const tx = emailRegistry.methods.remove_aud(audHash).send({ from: this.admin.getAddress() })
      await tx.wait({
        timeout: TESTNET_TIMEOUT,
      })
      console.log("Aud removed from contract")
    } catch (error) {
      console.error("Error removing aud from contract:", error)
    }
  }

  /**
   * Deploys a new instance of the Email Registry contract
   * @param options - The payment options to use for the transaction
   */
  async deployEmailRegistry(options?: SendInteractionOptions): Promise<EmailRegistryContract> {
    console.log("Deploying new registry contract...")

    const artifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.emailRegistry,
    )

    const contract = EmailRegistryContract.deploy(this.wallet, artifact, this.admin.getAddress())

    const deployed = await contract
      .send({
        from: this.admin.getAddress(),
        ...options,
      })
      .deployed({
        timeout: TESTNET_TIMEOUT,
      })
    this.emailRegistryAddress = deployed.address

    await this.contractService.setContractAddress(DEFAULT_CONTRACTS.emailRegistry, deployed.address)

    this.emailRegistryContract = deployed
    return deployed
  }

  /**
   * @param aud - The audience to initialize the contract with, (the client id from the jwt provider)
   * @param options - The options to use for the transaction
   */

  async deployEmailRegistryAndInitialize(aud: string, options?: SendInteractionOptions) {
    console.log("Deploying and initializing Email Registry contract...")
    // Deploy the contract
    const emailRegistry = await this.deployEmailRegistry(options)
    this.emailRegistryAddress = emailRegistry.address

    // Add audience
    console.log("Adding audience to contract...")
    await this.addAudToContract(aud, options)

    return emailRegistry
  }

  // TODO: Add upgrade logic
}
