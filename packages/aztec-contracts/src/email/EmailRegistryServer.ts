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
import { EmailRegistryStoreServer } from "./RegistryStoreServer.js"

// This will include the admin functions, such as deployment, updating the contract, adding and removing JWKs / AUDs.

// The issue with the current register email is that we will simulate whether the JWK is valid or not,
// The client should not have to worry about this.


export const JWK_UPDATE_INTERVAL = 60 * 60 * 1000 // 1 hour

let contractRegistrationInProgress = false

export class EmailRegistryServer {
  private emailRegistryStoreClient: EmailRegistryStoreClient
  private emailRegistryStoreServer: EmailRegistryStoreServer
  private googleClientId: string
  private wallet: ObsidionWallet // This will be the backend wallet
  private admin: BaseAccount
  private contractRegistrationPromise: Promise<void> | null = null
  private contractService: ContractService = ContractService.getInstance() //TODO: This will probs cause issues when testing, need to be explicit and pass in the correc tocntarct service instance.
  private emailRegistryContract: EmailRegistryContract | undefined
  public emailRegistryAddress: AztecAddress | undefined


  constructor(wallet: ObsidionWallet, admin: BaseAccount, backendUrl: string, networkId: string, googleClientId: string) {
    this.emailRegistryStoreClient = new EmailRegistryStoreClient(backendUrl, networkId)
    this.emailRegistryStoreServer = new EmailRegistryStoreServer(backendUrl, networkId)
    this.googleClientId = googleClientId
    this.wallet = wallet
    this.admin = admin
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

  private async simulatePublicIsValidJwk(jwkId: Fr): Promise<boolean> {
    console.log("simulatePublicIsValidJwk: ", jwkId.toString())
    const emailRegistry = await this.getEmailRegistry()

    console.log("emailRegistry: ", emailRegistry.address.toString())

    const valid = await emailRegistry.methods
      .is_valid_jwk(jwkId)
      .simulate({ from: this.admin.getAddress() })
    console.log("valid: ", valid)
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

        await this.emailRegistryStoreServer.addJwtToBackend(hash.toString())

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

          await this.emailRegistryStoreServer.removeJwtFromBackend(storedJwkId)
        }
      }
    }

    // Add any new keys that aren't already stored
    convertedCurrentGoogleKeys.forEach(async (key) => {
      if (!storedJwkIds.includes(key as `0x${string}`)) {
        await this.emailRegistryStoreServer.addJwtToBackend(key as `0x${string}`)
      }
    })
  }

  public async addAudToContract(options?: SendInteractionOptions) {
    console.log("addAudToContract...")
    //check if aud is already in the contract
    const audHashFr = Fr.fromString(processAud(this.googleClientId))
    const emailRegistry = await this.getEmailRegistry()

    try {
      const isAudInContract = await emailRegistry.methods
        .is_aud_allowed(audHashFr)
        .simulate({ from: this.admin.getAddress() })
      if (isAudInContract) {
        console.log("Aud already in contract")
        return
      }

      const tx = emailRegistry.methods
        .add_aud(audHashFr)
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

    try {
      const tx = emailRegistry.methods
        .remove_aud(Fr.fromString(processAud(aud)))
        .send({ from: this.admin.getAddress() })
      await tx.wait({
        timeout: TESTNET_TIMEOUT,
      })
      console.log("Aud removed from contract")
    } catch (error) {
      console.error("Error removing aud from contract:", error)
    }
  }

  // no need for fee options as admin has fees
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
    console.log("Email registry deployed to address:", deployed.address)

    await this.contractService.setContractAddress(DEFAULT_CONTRACTS.emailRegistry, deployed.address)

    this.emailRegistryContract = deployed
    return deployed
  }

  async deployEmailRegistryAndInitialize(options?: SendInteractionOptions) {
    console.log("Deploying and initializing Email Registry contract...")
    // Deploy the contract
    const emailRegistry = await this.deployEmailRegistry(options)
    this.emailRegistryAddress = emailRegistry.address

    // Initialize with Google keys
    console.log("Adding JWT keys to contract...")
    await this.updateContractJWK_ID(true, options)

    // Add audience
    console.log("Adding audience to contract...")
    await this.addAudToContract(options)

    return emailRegistry
  }

  public async fetchGooglePublicKeys(): Promise<Fr[]> {
    const publicKeyRegistry = new PublicKeyRegistry()
    const publicKeys = await publicKeyRegistry.getPublicKeys()
    return publicKeys.map((key) => Fr.fromString(key.jwk_id))
  }
}
