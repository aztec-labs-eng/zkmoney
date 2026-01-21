// This class is all of the methods needed for email registry that we dont want exposed to the client.

import { BaseAccount } from "@aztec/aztec.js/account"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { EmailRegistryStoreClient } from "./RegistryStoreClient.js"
import { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { DEFAULT_CONTRACTS } from "../services/contractService/constants.js"
import { ContractService } from "../services/contractService/ContractService.js"
import { EmailRegistryContract } from "../artifacts/EmailRegistry.js"
import { Fr } from "@aztec/aztec.js/fields"
import { TESTNET_TIMEOUT } from "../utils/constants.js"
import { ObsidionAccount } from "../obsidion/ObsidionAccount.js"
import { processAud } from "./utils.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { PublicKeyRegistry } from "./PublicKeyRegistry.js"
// import { EmailRegistryStoreServer } from "./RegistryStoreServer.js"

// This will include the admin functions, such as deployment, updating the contract, adding and removing JWKs / AUDs.

// The issue with the current register email is that we will simulate whether the JWK is valid or not,
// The client should not have to worry about this.


export const JWK_UPDATE_INTERVAL = 60 * 60 * 1000 // 1 hour

let contractRegistrationInProgress = false

export class EmailRegistryServer {
  private emailRegistryStoreClient: EmailRegistryStoreClient
  // private emailRegistryStoreServer: EmailRegistryStoreServer
  private wallet: ObsidionWallet // This will be the backend wallet
  private admin: BaseAccount
  private contractRegistrationPromise: Promise<void> | null = null
  private contractService: ContractService
  private emailRegistryContract: EmailRegistryContract | undefined
  public emailRegistryAddress: AztecAddress | undefined

  /**
   * @param wallet - The wallet to use for the email registry
   * @param admin - The admin account to use for the email registry
   * @param backendUrl - The backend URL to use for the email registry
   * @param networkId - The network ID to use for the email registry
   */

  constructor(wallet: ObsidionWallet, admin: BaseAccount, backendUrl: string, networkId: string, contractService?: ContractService) {
    this.emailRegistryStoreClient = new EmailRegistryStoreClient(backendUrl, networkId)
    // this.emailRegistryStoreServer = new EmailRegistryStoreServer(backendUrl, networkId)
    this.wallet = wallet
    this.admin = admin
    this.contractService = contractService ? contractService : ContractService.getInstance()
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
  public async checkAndUpdateJWK_ID() {
    const storedJwkIds = await this.emailRegistryStoreClient.getJwksFromBackend()
    if (!storedJwkIds) return

    const lastUpdateds = storedJwkIds.map((jwkId) => jwkId.lastUpdated)
    // if 24 hours have passed, update the contract
    let shouldUpdate = false
    for (const lastUpdated of lastUpdateds) {
      if (Date.now() - Number(lastUpdated) > JWK_UPDATE_INTERVAL) {
        shouldUpdate = true
      }
    }

    if (shouldUpdate) await this.updateContractJWK_ID(false)
  }

  public async simulatePublicIsValidJwk(jwkId: Fr): Promise<boolean> {
    const emailRegistry = await this.getEmailRegistry()
    const valid = await emailRegistry.methods
      .is_valid_jwk(jwkId)
      .simulate({ from: this.admin.getAddress() })
    return valid
  }

  public async updateContractJWK_ID(init?: boolean, options?: SendInteractionOptions) {
    console.log("updateContractJWK_ID...")
    const hashFields = await this.fetchGooglePublicKeys()
    const emailRegistry = await this.getEmailRegistry()

    // Check each hash and add if not already whitelisted
    for (const hash of hashFields) {
      let valid = false

      valid = await this.simulatePublicIsValidJwk(hash)

      if (!valid) {
        const tx = emailRegistry
          .withWallet(this.wallet)
          .methods.add_jwk(hash)
          .send({ from: this.admin.getAddress(), ...options })

        await tx.wait({
          timeout: TESTNET_TIMEOUT,
        })

        // await this.emailRegistryStoreServer.addJwtToBackend(hash.toString())

        console.log(`Added JWK ID: ${hash.toString()}`)
      }
    }

    if (!init) {
      // After adding new keys, check and remove old ones
      await this.removeOldJWK_ID(hashFields)
    }
  }

  private async removeOldJWK_ID(googlePublicKeys: Fr[], account?: ObsidionAccount) {
    console.log("removeOldJWK_ID...")
    const convertedCurrentGoogleKeys = googlePublicKeys.map((key) => `${key.toString()}`)
    console.log("currentGoogleKeys", convertedCurrentGoogleKeys)

    const jwkResponse = await this.emailRegistryStoreClient.getJwksFromBackend()
    if (!jwkResponse || !jwkResponse.length) {
      console.log("No stored JWK IDs found")
      return
    }

    const storedJwkIds = jwkResponse.map((jwkId) => jwkId.id)
    console.log("storedJwkIds", storedJwkIds)

    // Check each stored JWK ID and remove only the outdated ones
    for (const storedJwkId of storedJwkIds) {
      if (!convertedCurrentGoogleKeys.includes(storedJwkId)) {
        const emailRegistry = await this.getEmailRegistry()

        let isStillValid: boolean

        isStillValid = await this.simulatePublicIsValidJwk(Fr.fromString(storedJwkId))

        if (isStillValid) {
          console.log("removing", storedJwkId)
          const tx = emailRegistry
            .withWallet(this.wallet)
            .methods.remove_jwk(Fr.fromString(storedJwkId))
            .send({ from: this.admin.getAddress() })

          await tx.wait({
            timeout: TESTNET_TIMEOUT,
          })

          // await this.emailRegistryStoreServer.removeJwtFromBackend(storedJwkId)
        }
      }
    }

    // Add any new keys that aren't already stored
    // convertedCurrentGoogleKeys.forEach(async (key) => {
    //   if (!storedJwkIds.includes(key as `0x${string}`)) {
    //     await this.emailRegistryStoreServer.addJwtToBackend(key as `0x${string}`)
    //   }
    // })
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
      const tx = emailRegistry.methods
        .remove_aud(audHash)
        .send({ from: this.admin.getAddress() })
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
  async deployEmailRegistry(options?: SendInteractionOptions) {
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

    // Initialize with Google keys
    console.log("Adding JWT keys to contract...")
    await this.updateContractJWK_ID(true, options)

    // Add audience
    console.log("Adding audience to contract...")
    await this.addAudToContract(aud, options)

    return emailRegistry
  }

  public async fetchGooglePublicKeys(): Promise<Fr[]> {
    const publicKeyRegistry = new PublicKeyRegistry()
    const publicKeys = await publicKeyRegistry.getPublicKeys()
    return publicKeys.map((key) => Fr.fromString(key.jwk_id))
  }

  // TODO: add the upgrade logic
}
