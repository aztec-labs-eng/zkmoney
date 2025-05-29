import {
  AccountWallet,
  AztecAddress,
  ContractArtifact,
  ContractBase,
  deriveKeys,
  Fr,
  SendMethodOptions,
} from "@aztec/aztec.js"
import { GasSettings } from "@aztec/stdlib/gas"
import { EventEmitter } from "eventemitter3"
import { EmailRegistryContract } from "../artifacts/EmailRegistry.js"
import {
  stringToFixedByteArray,
  bytesToFields,
  EMAIL_LEN,
  processAud,
  JwtInput,
} from "../email/utils.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { EmailRegistryStoreClient } from "../email/RegistryStoreClient.js"
import { PublicKeyRegistry } from "../email/PublicKeyRegistry.js"
import {
  FEE_MULTIPLIER,
  RETRY_TRANSACTION_WAIT_OPTIONS,
  TESTNET_TIMEOUT,
} from "../utils/constants.js"
import { createAsyncTransaction, isValidBool } from "../utils/helper.js"
import { EmailTransactionResult, EmailRemoveTransactionResult } from "../utils/types.js"
import { simulatePublicCall } from "../utils/simulatePublic.js"
import { KernelAccountWalletWithKey } from "../kernel/KernelAccountWalletWithKey.js"
import { ContractService } from "./ContractService.js"
import assert from "assert"
export const JWK_UPDATE_INTERVAL = 60 * 60 * 1000 // 1 hour

export class EmailRegistryService extends EventEmitter {
  private admin: AccountWallet
  private emailRegistryStoreClient: EmailRegistryStoreClient
  private googleClientId: string
  private emailRegistryAddress: AztecAddress | undefined
  private contractService: ContractService | undefined

  constructor(
    admin: AccountWallet,
    backendUrl: string,
    googleClientId: string,
    networkId: string,
    emailRegistryAddress?: AztecAddress,
  ) {
    super()
    this.admin = admin
    this.emailRegistryAddress = emailRegistryAddress
    this.emailRegistryStoreClient = new EmailRegistryStoreClient(backendUrl, networkId)
    this.googleClientId = googleClientId

    //try to get ContractService singleton Instance
    try {
      this.contractService = ContractService.getInstance()

      if (this.contractService) {
        this.contractService.registerContractWithName("emailRegistry").catch((error) => {
          console.error("Error registering email registry contract:", error)
        })
      }
    } catch (error) {
      console.error("Error getting ContractService instance:", error)
    }
  }

  public async getEmailRegistry(): Promise<EmailRegistryContract | undefined> {
    // If we don't have the address yet, try to get it directly from localStorage
    if (!this.emailRegistryAddress) {
      try {
        // Try to get the address from localStorage directly using the same pattern as AddressStorage
        if (typeof window !== "undefined" && window.localStorage) {
          const ADDRESS_STORAGE_KEY = "obsidion_addresses"
          const storedAddressesStr = localStorage.getItem(ADDRESS_STORAGE_KEY)

          if (storedAddressesStr) {
            const network = localStorage.getItem("obsidion_network")
              ? JSON.parse(localStorage.getItem("obsidion_network")!).name
              : "testnet"

            const addresses = JSON.parse(storedAddressesStr)
            const networkAddresses = addresses[network]

            if (networkAddresses && networkAddresses.emailRegistry) {
              console.log(
                `Retrieved Email Registry address from localStorage: ${networkAddresses.emailRegistry}`,
              )
              this.emailRegistryAddress = AztecAddress.fromString(networkAddresses.emailRegistry)
            }
          }
        }
      } catch (error) {
        console.log("Could not get address from localStorage, will try ContractService")
      }
    }

    // If we still don't have an address, try to get it from ContractService
    if (!this.emailRegistryAddress) {
      if (!this.contractService) {
        try {
          this.contractService = ContractService.getInstance()
        } catch (error) {
          throw new Error("ContractService not available, cannot fetch contract")
        }
      }
      if (this.contractService) {
        try {
          //get address from contract service
          this.emailRegistryAddress = await this.contractService.getContractAddress("emailRegistry")
          if (!this.emailRegistryAddress) {
            throw new Error("Email registry address not found")
          }
          console.log(`Fetched Email Registry contract at ${this.emailRegistryAddress.toString()}`)
        } catch (error) {
          console.error("Error fetching Email Registry contract from ContractService:", error)
          throw error
        }
      }

      if (!this.emailRegistryAddress) {
        throw new Error("Email registry address not found")
      }
    }

    // At this point we should have an address, create and return the contract instance
    if (this.contractService) {
      try {
        const artifact = await this.contractService.getArtifactForContract("emailRegistry")
        return this.contractService.getContractWithArtifactAndAddress(
          this.emailRegistryAddress,
          this.admin,
          artifact,
        )
      } catch (error) {
        console.error("Error creating instance from existing address:", error)
        throw error
      }
    } else {
      throw new Error("Contract service not available to create instance from address")
    }
  }

  public async getEmailRegistryWithAddress(
    emailRegistryAddress: AztecAddress,
  ): Promise<EmailRegistryContract | undefined> {
    const artifact = await this.contractService?.getArtifactForContract("emailRegistry")
    if (!artifact) {
      throw new Error("Email registry artifact not found")
    }
    const emailRegistryInstance = this.contractService?.getContractWithArtifactAndAddress(
      emailRegistryAddress,
      this.admin,
      artifact,
    )
    return emailRegistryInstance
  }

  public async registerEmail(
    account: KernelAccountWalletWithKey | AccountWallet,
    input: JwtInput,
    preEmailHash: bigint,
    subHash: bigint,
    options?: SendMethodOptions,
    emailRegistryAddress?: AztecAddress,
  ): Promise<EmailTransactionResult> {
    let emailRegistry: EmailRegistryContract | undefined

    try {
      if (emailRegistryAddress) {
        emailRegistry = await this.getEmailRegistryWithAddress(emailRegistryAddress)
        if (!emailRegistry) {
          console.error("Failed to get email registry with provided address")
          throw new Error("Email registry not found with provided address")
        }
      } else {
        emailRegistry = await this.getEmailRegistry()
        if (!emailRegistry) {
          console.error("Failed to retrieve email registry contract")
          throw new Error("Email registry not found")
        }
      }
    } catch (error) {
      console.error("Error getting email registry:", error)
      throw error
    }

    console.log("Email registry:", emailRegistry.address.toString())
    assert(emailRegistry, "Email registry not found")

    this.emit("status", "initializing", 10)

    try {
      console.log("Updating JWK IDs...")
      await this.updateContractJWK_ID(
        false,
        account instanceof KernelAccountWalletWithKey ? account : undefined,
      )

      console.log("JWK IDs updated, retrying validation...")
      // Try the validation again
      this.emit("status", "simulating", 20)

      if (!this.emailRegistryAddress) {
        throw new Error("Email registry address not found")
      }
      let isNowValid
      if (account instanceof KernelAccountWalletWithKey) {
        const args = [Fr.fromString(input.jwk_id)]
        isNowValid = await this.simulatePublicIsValidJwk(
          args,
          account,
          this.emailRegistryAddress,
          emailRegistry.artifact,
        )
        console.log("result", isNowValid)
      } else {
        isNowValid = await emailRegistry
          .withWallet(account)
          .methods.is_valid_jwk(Fr.fromString(input.jwk_id))
          .simulate()
      }
      console.log(`Rechecked JWK ID ${input.jwk_id} - Valid: ${isNowValid}`)

      if (!isNowValid) {
        throw new Error(
          `JWT ID ${input.jwk_id} still not registered in contract after update. Please try again later.`,
        )
      }
    } catch (error: unknown) {
      if (error instanceof Error) {
        throw new Error(
          `JWT ID ${input.jwk_id} not registered in contract. Please ensure Google keys are properly synchronized.`,
        )
      }
      throw error
    }

    try {
      console.log("Starting email registration...")

      // Decode the email being registered
      const decoder = new TextDecoder()
      const nullIndex = input.email_bytes.indexOf(0)
      const cleanBytes =
        nullIndex === -1 ? input.email_bytes : input.email_bytes.slice(0, nullIndex)
      const email = decoder.decode(cleanBytes)

      // Send transaction to register email in contract
      const sendOptions = await this._getDefaultSendOptions(account, options)
      console.log("sendOptions", sendOptions)

      return createAsyncTransaction(
        // Initialize and send transaction
        async () => {
          try {
            this.emit("status", "constructing", 40)
            const call = emailRegistry.withWallet(account).methods.add_email(input as any)

            // Emit proving status
            this.emit("status", "proving and sending", 60)

            const txResponse = call.send({ ...sendOptions })

            // Get transaction hash immediately
            const txHash = (await txResponse.getTxHash()).toString()

            return { tx: txResponse, txHash, email }
          } catch (error: unknown) {
            if (error instanceof Error && error.message?.includes("authenticator not installed")) {
              throw new Error(
                "This account needs to be set up with authentication before registering an email. Please create a new account first.",
              )
            }
            console.error("Email registration initialization failed:", error)
            this.emit("status", "failed", 100, undefined)
            throw error
          }
        },
        // Wait for transaction completion
        async ({ tx, txHash, email }) => {
          try {
            // Mining step
            this.emit("status", "mining", 80)

            await tx.wait({
              timeout: TESTNET_TIMEOUT,
            })

            this.emit("status", "success", 100, txHash)

            await this.emailRegistryStoreClient.sendSubHashToBackend(preEmailHash, subHash)

            return { txHash, email }
          } catch (error) {
            console.error("Email registration failed during wait:", error)
            this.emit("status", "failed", 100, txHash)
            throw new Error(error instanceof Error ? error.message : "Email registration failed")
          }
        },
      )
    } catch (error) {
      console.error("Email registration failed:", error)
      this.emit("status", "failed", 100, undefined)
      throw new Error(error instanceof Error ? error.message : "Email registration failed")
    }
  }

  public async changeEmail(
    account: AccountWallet,
    currentEmail: string,
    input: JwtInput, // TODO: add type,
    preEmailHash: bigint,
    subHash: bigint,
    options?: SendMethodOptions,
  ): Promise<EmailTransactionResult> {
    const emailRegistry = await this.getEmailRegistry()
    if (!emailRegistry) {
      throw new Error("Email registry not found")
    }

    this.emit("status", "initializing", 10)

    const oldEmailHash = await this.getEmailHash(currentEmail)

    try {
      console.log("Starting email change...")
      console.log("Account address:", account.getAddress().toString())

      this.emit("status", "simulating", 20)

      const sendOptions = await this._getDefaultSendOptions(account, options)

      // Decode the new email being registered
      const decoder = new TextDecoder()
      const nullIndex = input.email_bytes.indexOf(0)
      const cleanBytes =
        nullIndex === -1 ? input.email_bytes : input.email_bytes.slice(0, nullIndex)
      const email = decoder.decode(cleanBytes)

      return createAsyncTransaction(
        // Initialize and send transaction
        async () => {
          try {
            this.emit("status", "constructing", 40)

            const call = emailRegistry
              .withWallet(account)
              .methods.change_email(oldEmailHash, input as any)

            this.emit("status", "proving and sending", 60)

            const txResponse = call.send({ ...sendOptions })

            const txHash = (await txResponse.getTxHash()).toString()

            return { tx: txResponse, txHash, email }
          } catch (error) {
            console.error("Email change initialization failed:", error)
            this.emit("status", "failed", 100, undefined)
            throw new Error(error instanceof Error ? error.message : "Email change failed")
          }
        },
        // Wait for transaction completion
        async ({ tx, txHash, email }) => {
          try {
            // Wait for transaction to be included in a block
            this.emit("status", "mining", 80)

            await tx.wait({
              timeout: TESTNET_TIMEOUT,
            })

            this.emit("status", "success", 100, txHash)

            console.log("Updating email in registry...")
            await this.emailRegistryStoreClient.sendSubHashToBackend(preEmailHash, subHash)

            return { txHash, email }
          } catch (error) {
            console.error("Email change failed during wait:", error)
            this.emit("status", "failed", 100, txHash)
            throw new Error(error instanceof Error ? error.message : "Email change failed")
          }
        },
      )
    } catch (error) {
      console.error("Email change failed:", error)
      this.emit("status", "failed", 100, undefined)
      throw new Error(error instanceof Error ? error.message : "Email change failed")
    }
  }

  public async removeEmail(
    account: AccountWallet,
    email: string,
    options?: SendMethodOptions,
  ): Promise<EmailRemoveTransactionResult> {
    this.emit("status", "initializing", 10)

    try {
      const emailRegistry = await this.getEmailRegistry()
      if (!emailRegistry) {
        throw new Error("Email registry not found")
      }

      const emailHash = await this.getEmailHash(email)

      const sendOptions = await this._getDefaultSendOptions(account, options)

      this.emit("status", "simulating", 20)

      return createAsyncTransaction(
        // Initialize and send transaction
        async () => {
          try {
            this.emit("status", "constructing", 40)

            const removeEmailCall = emailRegistry
              .withWallet(account)
              .methods.remove_email(emailHash)

            this.emit("status", "proving and sending", 60)

            const txResponse = removeEmailCall.send({ ...sendOptions })

            // Get transaction hash immediately
            const txHash = (await txResponse.getTxHash()).toString()

            return { tx: txResponse, txHash }
          } catch (error) {
            console.error("Failed to remove email initialization:", error)
            this.emit("status", "failed", 100, undefined)
            throw new Error(error instanceof Error ? error.message : "Failed to remove email")
          }
        },
        // Wait for transaction completion
        async ({ tx, txHash }) => {
          try {
            this.emit("status", "mining", 80)

            await tx.wait({
              timeout: TESTNET_TIMEOUT,
            })

            this.emit("status", "success", 100, txHash)

            return { txHash }
          } catch (error) {
            console.error("Failed to remove email during wait:", error)
            this.emit("status", "failed", 100, txHash)
            throw new Error(error instanceof Error ? error.message : "Failed to remove email")
          }
        },
      )
    } catch (err) {
      console.error("Failed to remove email:", err)
      this.emit("status", "failed", 100, undefined)
      throw err
    }
  }

  public async removeEmailWithProof(
    account: AccountWallet,
    input: JwtInput,
    options?: SendMethodOptions,
  ): Promise<EmailRemoveTransactionResult> {
    const emailRegistry = await this.getEmailRegistry()
    if (!emailRegistry) {
      throw new Error("Email registry not found")
    }

    const sendOptions = await this._getDefaultSendOptions(account, options)
    console.log("sendOptions", sendOptions)

    return createAsyncTransaction(
      async () => {
        try {
          this.emit("status", "constructing", 20)
          const call = emailRegistry
            .withWallet(account)
            .methods.remove_email_with_proof(input as any)
          // Emit proving status
          this.emit("status", "proving and sending", 60)

          const txResponse = call.send({ ...sendOptions })

          // Get transaction hash immediately
          const txHash = (await txResponse.getTxHash()).toString()

          return { tx: txResponse, txHash }
        } catch (error) {
          console.error("Failed to remove email with proof initialization:", error)
          this.emit("status", "failed", 100, undefined)
          throw new Error(
            error instanceof Error ? error.message : "Failed to remove email with proof",
          )
        }
      },
      // Wait for transaction completion
      async ({ tx, txHash }) => {
        try {
          // Mining step
          this.emit("status", "mining", 80)

          await tx.wait({
            timeout: TESTNET_TIMEOUT,
          })

          this.emit("status", "success", 100, txHash)

          return { txHash }
        } catch (error) {
          console.error("Email registration failed during wait:", error)
          this.emit("status", "failed", 100, txHash)
          throw new Error(error instanceof Error ? error.message : "Email registration failed")
        }
      },
    )
  }

  public async getRegisteredAddress(
    email: string,
    account: KernelAccountWalletWithKey | AccountWallet,
  ): Promise<string | null> {
    try {
      const emailRegistry = await this.getEmailRegistry()
      if (!emailRegistry) {
        throw new Error("Email registry not found")
      }

      // Hash the email using the same method as in the contract
      const emailHash: Fr = (await this.getEmailHash(email)) as unknown as Fr
      //TODO: This is gross and there is no way it works

      let associatedAddress: string | null = null

      if (account instanceof KernelAccountWalletWithKey) {
        // Query the registry
        const args = [emailHash]
        const functionSignature = "get_associated_address(Field)"

        const preassociatedAddress = await simulatePublicCall(
          account,
          emailRegistry.artifact,
          functionSignature,
          emailRegistry.address,
          args,
        )

        // Check if address has 10 or more leading zeros
        const addrStr = preassociatedAddress.toString()
        if (addrStr.startsWith("0x") && addrStr.slice(2).startsWith("0".repeat(10))) {
          return null
        }

        associatedAddress = preassociatedAddress ? preassociatedAddress.toString() : null
      } else {
        associatedAddress = await emailRegistry
          .withWallet(account)
          .methods.get_associated_address(emailHash)
          .simulate()
      }
      return associatedAddress
    } catch (error) {
      console.error("Failed to get address from registry:", error)
      return null
    }
  }

  public async checkAndUpdateJWK_ID(account?: KernelAccountWalletWithKey) {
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

    if (shouldUpdate) await this.updateContractJWK_ID(false, account)
  }

  public async updateContractJWK_ID(init?: boolean, account?: KernelAccountWalletWithKey) {
    const hashFields = await this.fetchGooglePublicKeys()
    const emailRegistry = await this.getEmailRegistry()
    if (!emailRegistry) {
      throw new Error("Email registry not found")
    }

    // Check each hash and add if not already whitelisted
    for (const hash of hashFields) {
      let valid = false

      if (account) {
        const args = [hash]
        valid = await this.simulatePublicIsValidJwk(
          args,
          account,
          emailRegistry.address,
          emailRegistry.artifact,
        )
      } else {
        // Fallback to direct contract simulation if no account provided
        valid = await emailRegistry.withWallet(this.admin).methods.is_valid_jwk(hash).simulate()
      }

      if (!valid) {
        const tx = await emailRegistry.withWallet(this.admin).methods.add_jwk(hash).send()

        await tx.wait({
          timeout: TESTNET_TIMEOUT,
        })

        await this.emailRegistryStoreClient.addJwtToBackend(hash.toString())

        console.log(`Added JWK ID: ${hash.toString()}`)
      }
    }

    if (!init) {
      // After adding new keys, check and remove old ones
      await this.removeOldJWK_ID(hashFields)
    }
  }

  public async sendSubHashToBackend(preEmailHash: bigint, subHash: bigint) {
    await this.emailRegistryStoreClient.sendSubHashToBackend(preEmailHash, subHash)
  }

  public async is_valid_jwk(
    jwkId: Fr,
    account?: KernelAccountWalletWithKey | AccountWallet,
  ): Promise<boolean> {
    const emailRegistry = await this.getEmailRegistry()
    if (!emailRegistry) {
      throw new Error("Email registry not found")
    }
    let valid
    if (account instanceof KernelAccountWalletWithKey) {
      const args = [jwkId]
      valid = await this.simulatePublicIsValidJwk(
        args,
        account,
        emailRegistry.address,
        emailRegistry.artifact,
      )
    } else {
      valid = await emailRegistry.methods.is_valid_jwk(jwkId).simulate()
    }
    return valid
  }

  private async removeOldJWK_ID(googlePublicKeys: Fr[], account?: KernelAccountWalletWithKey) {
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
        if (!emailRegistry) {
          throw new Error("Email registry not found")
        }
        let isStillValid: boolean
        if (account) {
          const args = [Fr.fromString(storedJwkId)]
          isStillValid = await this.simulatePublicIsValidJwk(
            args,
            account,
            emailRegistry.address,
            emailRegistry.artifact,
          )
        } else {
          isStillValid = await emailRegistry
            .withWallet(this.admin)
            .methods.is_valid_jwk(Fr.fromString(storedJwkId))
            .simulate()
        }

        if (isStillValid) {
          console.log("removing", storedJwkId)
          const tx = await emailRegistry
            .withWallet(this.admin)
            .methods.remove_jwk(Fr.fromString(storedJwkId))
            .send()

          await tx.wait({
            timeout: TESTNET_TIMEOUT,
          })

          await this.emailRegistryStoreClient.removeJwtFromBackend(storedJwkId)
        }
      }
    }

    // Add any new keys that aren't already stored
    convertedCurrentGoogleKeys.forEach(async (key) => {
      if (!storedJwkIds.includes(key as `0x${string}`)) {
        await this.emailRegistryStoreClient.addJwtToBackend(key as `0x${string}`)
      }
    })
  }

  public async addAudToContract() {
    //check if aud is already in the contract
    const audHashFr = Fr.fromString(processAud(this.googleClientId))
    const emailRegistry = await this.getEmailRegistry()
    if (!emailRegistry) {
      throw new Error("Email registry not found")
    }

    try {
      const isAudInContract = await emailRegistry.methods.is_aud_allowed(audHashFr).simulate()
      if (isAudInContract) {
        console.log("Aud already in contract")
        return
      }

      const tx = await emailRegistry.methods.add_aud(audHashFr).send()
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
    if (!emailRegistry) {
      throw new Error("Email registry not found")
    }
    try {
      const tx = await emailRegistry.methods.remove_aud(Fr.fromString(processAud(aud))).send()
      await tx.wait({
        timeout: TESTNET_TIMEOUT,
      })
      console.log("Aud removed from contract")
    } catch (error) {
      console.error("Error removing aud from contract:", error)
    }
  }

  public async fetchGooglePublicKeys(): Promise<Fr[]> {
    const publicKeyRegistry = new PublicKeyRegistry()
    const publicKeys = await publicKeyRegistry.getPublicKeys()
    return publicKeys.map((key) => Fr.fromString(key.hash))
  }

  // no need for fee options as admin has fees
  async deployEmailRegistry() {
    console.log("Deploying new registry contract...")

    const emailRegistrySecretKey = Fr.random()
    const emailRegistryPublicKeys = (await deriveKeys(emailRegistrySecretKey)).publicKeys

    if (!this.contractService) {
      throw new Error("Contract service not found")
    }

    const artifact = await this.contractService.getArtifactForContract("emailRegistry")

    const contract = EmailRegistryContract.deployWithPublicKeys(
      emailRegistryPublicKeys,
      this.admin,
      this.admin.getAddress(),
      artifact,
    )

    const deployed = await contract.send().deployed({
      timeout: TESTNET_TIMEOUT,
    })
    this.emailRegistryAddress = deployed.address
    console.log("Email registry deployed to address:", deployed.address)
    return deployed
  }

  async deployEmailRegistryAndInitialize() {
    if (!this.contractService) {
      throw new Error("Contract service not found")
    }

    console.log("Deploying and initializing Email Registry contract...")
    // Deploy the contract
    const emailRegistry = await this.deployEmailRegistry()
    this.emailRegistryAddress = emailRegistry.address

    // After deployment, get a contract instance
    const emailRegistryInstance = await this.getEmailRegistry()
    if (!emailRegistryInstance) {
      throw new Error("Failed to get email registry instance after deployment")
    }

    // Initialize with Google keys
    console.log("Adding JWT keys to contract...")
    await this.updateContractJWK_ID(true)

    // Add audience
    console.log("Adding audience to contract...")
    await this.addAudToContract()

    return emailRegistry
  }

  async getEmailHash(email: string) {
    const emailBytes = stringToFixedByteArray(email, EMAIL_LEN)
    const emailFields = bytesToFields(emailBytes)
    const preEmailHash = poseidon2Hash(emailFields)
    const subHash = await this.emailRegistryStoreClient.getSubHashFromBackend(preEmailHash)
    const emailHash = poseidon2Hash([BigInt(subHash), preEmailHash])
    console.log("emailHash", emailHash)
    return emailHash
  }

  private async simulatePublicIsValidJwk(
    args: Fr[],
    account: KernelAccountWalletWithKey,
    contractAddress: AztecAddress,
    artifact: ContractArtifact,
  ): Promise<boolean> {
    const functionSignature = "is_valid_jwk(Field)"
    const response = await simulatePublicCall(
      account,
      artifact,
      functionSignature,
      contractAddress,
      args,
    )
    if (!response) {
      throw new Error("Failed to simulate public is_valid_jwk")
    }
    const valid = isValidBool(response)
    return valid
  }

  private async _getDefaultSendOptions(
    account: AccountWallet | KernelAccountWalletWithKey, // AccountWallet should cover KernelAccountWalletWithKey if it extends it
    existingOptions?: SendMethodOptions,
  ): Promise<SendMethodOptions> {
    if (existingOptions) {
      return existingOptions
    }
    return {
      fee: {
        gasSettings: GasSettings.default({
          maxFeesPerGas: (await account.getCurrentBaseFees()).mul(FEE_MULTIPLIER),
        }),
      },
      nonce: Fr.random(),
      cancellable: true,
    }
  }
}
