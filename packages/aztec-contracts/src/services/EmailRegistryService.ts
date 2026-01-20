import { poseidon2Hash } from "@zkpassport/poseidon2"
import { EmailRegistryContract } from "../artifacts/EmailRegistry.js"
import {
  EmailRegistryStoreClient,
  PublicKeyRegistry,
  stringToFixedByteArray,
  bytesToFields,
  EMAIL_LEN,
  processAud,
  JwtInput,
  encodeJwtInput,
} from "../email/index.js"
import { ObsidionAccount } from "../obsidion/ObsidionAccount.js"
import {
  TESTNET_TIMEOUT,
  EmailTransactionResult,
  EmailRemoveTransactionResult,
} from "../utils/index.js"
import { DEFAULT_CONTRACTS } from "./index.js"
import { MethodOptions, ServiceContractBase } from "./ServiceBase.js"
import { assert } from "ts-essentials"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { BaseAccount } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { DeployOptions, SendInteractionOptions, SentTx } from "@aztec/aztec.js/contracts"
import { TxExecutionRequest } from "@aztec/stdlib/tx"
import { Fr } from "@aztec/aztec.js/fields"

export const JWK_UPDATE_INTERVAL = 60 * 60 * 1000 // 1 hour

export class EmailRegistryService extends ServiceContractBase {
  private admin: BaseAccount
  private emailRegistryStoreClient: EmailRegistryStoreClient
  private googleClientId: string

  constructor(
    wallet: ObsidionWallet,
    admin: BaseAccount,
    backendUrl: string,
    googleClientId: string,
    networkId: string,
    emailRegistryAddress?: AztecAddress,
  ) {
    super(DEFAULT_CONTRACTS.emailRegistry, wallet, emailRegistryAddress)
    this.admin = admin
    this.emailRegistryStoreClient = new EmailRegistryStoreClient(backendUrl, networkId)
    this.googleClientId = googleClientId
  }

  public async getEmailRegistryContract(): Promise<EmailRegistryContract> {
    return (await this.getContract()) as EmailRegistryContract
  }

  public async registerEmail(
    input: JwtInput,
    preEmailHash: bigint,
    subHash: bigint,
    account: ObsidionAccount | BaseAccount,
    options?: MethodOptions<{
      emailTxRequest?: TxExecutionRequest
    }>,
  ): Promise<EmailTransactionResult> {
    const emailRegistry = await this.getEmailRegistryContract()

    console.log("Email registry:", emailRegistry.address.toString())
    assert(emailRegistry, "Email registry not found")

    this.emitInit()

    try {
      console.log("Updating JWK IDs...")
      await this.updateContractJWK_ID(false)

      console.log("JWK IDs updated, retrying validation...")
      const isNowValid = await this.getIsValidJwk(Fr.fromString(input.jwk_id))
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

    console.log("Starting email registration...")
    const email = await this.decodeEmail(input)
    const sendOptions =
      options?.sendOptions ?? (await this.wallet.getDefaultSendOptions(account.getAddress()))
    console.log("sendOptions", sendOptions)

    // Handle the case where we have a pre-built TxRequest (can't use sendAndWait pattern)
    if (options?.emailTxRequest) {
      this.emitProveAndSend()
      const provenTx = await this.wallet.pxe.proveTx(options.emailTxRequest)
      const txObj = await provenTx.toTx()
      await this.wallet.node.sendTx(txObj)
      const tx = new SentTx(this.wallet.node, async () => txObj.getTxHash())
      const txHash = (await tx.getTxHash()).toString()
      this.emitMining()
      await tx.wait({ timeout: TESTNET_TIMEOUT })
      this.emitSuccess(txHash)
      await this.emailRegistryStoreClient.sendSubHashToBackend(preEmailHash, subHash)
      return { txPromise: Promise.resolve({ txHash, email }), txHash: Promise.resolve(txHash) }
    }

    const initFn = async () => {
      console.log("calling add_email...")
      const interaction = emailRegistry.methods.add_email(encodeJwtInput(input))
      return { interaction, email }
    }

    const buildResult = async ({ txHash, email }: Record<string, unknown>) => {
      await this.emailRegistryStoreClient.sendSubHashToBackend(preEmailHash, subHash)
      return { txHash: txHash as string, email: email as string }
    }

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
    })
  }

  public async changeEmail(
    currentEmail: string,
    input: JwtInput,
    preEmailHash: bigint,
    subHash: bigint,
    account: ObsidionAccount | BaseAccount,
    options?: MethodOptions,
  ): Promise<EmailTransactionResult> {
    const emailRegistry = await this.getEmailRegistryContract()

    this.emitInit()

    console.log("Starting email change...")
    console.log("Account address:", account.getAddress().toString())

    const oldEmailHash = await this.getEmailHash(currentEmail)
    const email = await this.decodeEmail(input)

    const sendOptions =
      options?.sendOptions ?? (await this.wallet.getDefaultSendOptions(account.getAddress()))

    const initFn = async () => {
      const interaction = emailRegistry.methods.change_email(oldEmailHash, encodeJwtInput(input))
      return { interaction, email }
    }

    const buildResult = async ({ txHash, email }: Record<string, unknown>) => {
      console.log("Updating email in registry...")
      await this.emailRegistryStoreClient.sendSubHashToBackend(preEmailHash, subHash)
      return { txHash: txHash as string, email: email as string }
    }

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
    })
  }

  public async removeEmail(
    email: string,
    account: ObsidionAccount | BaseAccount,
    options?: MethodOptions,
  ): Promise<EmailRemoveTransactionResult> {
    this.emitInit()

    const emailRegistry = await this.getEmailRegistryContract()
    const emailHash = await this.getEmailHash(email)
    const sendOptions =
      options?.sendOptions ?? (await this.wallet.getDefaultSendOptions(account.getAddress()))

    const initFn = async () => {
      const interaction = emailRegistry.methods.remove_email(emailHash)
      return { interaction }
    }

    const buildResult = ({ txHash }: Record<string, unknown>) => ({ txHash: txHash as string })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
    })
  }

  public async removeEmailWithProof(
    input: JwtInput,
    account: ObsidionAccount | BaseAccount,
    options?: MethodOptions,
  ): Promise<EmailRemoveTransactionResult> {
    const emailRegistry = await this.getEmailRegistryContract()

    this.emitInit()

    const sendOptions =
      options?.sendOptions ?? (await this.wallet.getDefaultSendOptions(account.getAddress()))
    console.log("sendOptions", sendOptions)

    const initFn = async () => {
      const interaction = emailRegistry.methods.remove_email_with_proof(encodeJwtInput(input))
      return { interaction }
    }

    const buildResult = ({ txHash }: Record<string, unknown>) => ({ txHash: txHash as string })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
    })
  }

  public async getRegisteredAddress(
    email: string,
    account: ObsidionAccount | BaseAccount,
  ): Promise<string | null> {
    console.log("getRegisteredAddress: ", email, account.getAddress().toString())
    try {
      // Hash the email using the same method as in the contract
      const emailHash: Fr = (await this.getEmailHash(email)) as unknown as Fr
      console.log("emailHash: ", emailHash.toString())

      const emailRegistry = await this.getEmailRegistryContract()
      const call = await emailRegistry.methods.get_associated_address(emailHash).getFunctionCall()
      const rawResult = await this.wallet.simulatePublicCalls([call])

      const addressField = rawResult[0]?.[0]
      if (!addressField) throw new Error("Failed to get associated address")

      const preassociatedAddress = AztecAddress.fromField(addressField)
      console.log("preassociatedAddress: ", preassociatedAddress.toString())

      // Check if address has 10 or more leading zeros (essentially zero address)
      const addrStr = preassociatedAddress.toString()
      if (addrStr.startsWith("0x") && addrStr.slice(2).startsWith("0".repeat(10))) {
        return null
      }

      return preassociatedAddress.toString()
    } catch (error) {
      console.log("simulatePublicCalls failed, falling back to contract instance method:", error)
      // Fallback to contract instance method
      try {
        const emailRegistry = await this.getEmailRegistryContract()
        const emailHash: Fr = (await this.getEmailHash(email)) as unknown as Fr

        const preassociatedAddress = await emailRegistry.methods
          .get_associated_address(emailHash)
          .simulate({ from: account.getAddress() })

        const addrStr = preassociatedAddress.toString()
        if (addrStr.startsWith("0x") && addrStr.slice(2).startsWith("0".repeat(10))) {
          return null
        }
        return preassociatedAddress ? preassociatedAddress.toString() : null
      } catch (fallbackError) {
        console.error("Fallback also failed:", fallbackError)
        return null
      }
    }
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

  public async updateContractJWK_ID(init?: boolean, options?: MethodOptions) {
    console.log("updateContractJWK_ID...")
    const hashFields = await this.fetchGooglePublicKeys()
    const emailRegistry = await this.getEmailRegistryContract()

    const sendOptions =
      options?.sendOptions ?? (await this.wallet.getDefaultSendOptions(this.admin.getAddress()))

    // Check each hash and add if not already whitelisted
    for (const hash of hashFields) {
      let valid = false

      valid = await this.getIsValidJwk(hash)

      if (!valid) {
        const interaction = emailRegistry.methods.add_jwk(hash)

        // Profile if requested
        if (options?.profile) {
          await this.profileInteraction(interaction, { from: this.admin.getAddress() })
        }

        const tx = interaction.send(sendOptions)

        await tx.wait({
          timeout: TESTNET_TIMEOUT,
        })

        await this.emailRegistryStoreClient.addJwtToBackend(hash.toString())

        console.log(`Added JWK ID: ${hash.toString()}`)
      }
    }

    if (!init) {
      // After adding new keys, check and remove old ones
      await this.removeOldJWK_ID(hashFields, options)
    }
  }

  public async checkEmailHash(email: string): Promise<boolean> {
    try {
      const preEmailHash = await this.getPreEmailHash(email)
      const subHash = await this.emailRegistryStoreClient.getSubHashFromBackend(preEmailHash)
      return subHash !== undefined
    } catch (error) {
      console.error("Failed to check email hash:", error)
      return false
    }
  }

  public async sendSubHashToBackend(preEmailHash: bigint, subHash: bigint) {
    await this.emailRegistryStoreClient.sendSubHashToBackend(preEmailHash, subHash)
  }

  private async removeOldJWK_ID(googlePublicKeys: Fr[], options?: MethodOptions) {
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
        const emailRegistry = await this.getEmailRegistryContract()

        let isStillValid: boolean

        isStillValid = await this.getIsValidJwk(Fr.fromString(storedJwkId))

        const sendOptions =
          options?.sendOptions ?? (await this.wallet.getDefaultSendOptions(this.admin.getAddress()))

        if (isStillValid) {
          console.log("removing", storedJwkId)
          const interaction = emailRegistry.methods.remove_jwk(Fr.fromString(storedJwkId))

          // Profile if requested
          if (options?.profile) {
            await this.profileInteraction(interaction, { from: this.admin.getAddress() })
          }

          const tx = interaction.send(sendOptions)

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

  public async addAudToContract(options?: MethodOptions) {
    console.log("addAudToContract...")
    const audHashFr = Fr.fromString(processAud(this.googleClientId))

    const sendOptions =
      options?.sendOptions ?? (await this.wallet.getDefaultSendOptions(this.admin.getAddress()))

    try {
      const isAudInContract = await this.getIsAudAllowed(audHashFr)

      if (isAudInContract) {
        console.log("Aud already in contract")
        return
      }

      const emailRegistry = await this.getEmailRegistryContract()
      const interaction = emailRegistry.methods.add_aud(audHashFr)

      // Profile if requested
      if (options?.profile) {
        await this.profileInteraction(interaction, { from: this.admin.getAddress() })
      }

      const tx = interaction.send(sendOptions)
      await tx.wait({
        timeout: TESTNET_TIMEOUT,
      })
      console.log("Aud added to contract")
    } catch (error) {
      console.error("Error adding aud to contract:", error)
    }
  }

  public async removeAudFromContract(aud: string, options?: MethodOptions) {
    const emailRegistry = await this.getEmailRegistryContract()

    const sendOptions =
      options?.sendOptions ?? (await this.wallet.getDefaultSendOptions(this.admin.getAddress()))
    try {
      const interaction = emailRegistry.methods.remove_aud(Fr.fromString(processAud(aud)))

      // Profile if requested
      if (options?.profile) {
        await this.profileInteraction(interaction, { from: this.admin.getAddress() })
      }

      const tx = interaction.send(sendOptions)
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
  public async deployEmailRegistry(options?: DeployOptions) {
    console.log("Deploying new registry contract...")
    const deployed = await this.deployContract(this.admin, [this.admin.getAddress()], options)
    console.log("Email registry deployed to address:", deployed?.address)
    return deployed as EmailRegistryContract
  }

  public async deployEmailRegistryAndInitialize(options?: MethodOptions) {
    console.log("Deploying and initializing Email Registry contract...")
    // Deploy the contract
    const emailRegistry = await this.deployEmailRegistry(options?.sendOptions)

    // Initialize with Google keys
    console.log("Adding JWT keys to contract...")
    await this.updateContractJWK_ID(true, options)

    // Add audience
    console.log("Adding audience to contract...")
    await this.addAudToContract(options)

    return emailRegistry
  }

  private async getEmailHash(email: string) {
    const preEmailHash = await this.getPreEmailHash(email)
    const subHash = await this.emailRegistryStoreClient.getSubHashFromBackend(preEmailHash)
    assert(subHash !== null, "Sub hash not found")
    const emailHash = poseidon2Hash([BigInt(subHash), preEmailHash])
    console.log("emailHash", emailHash)
    return emailHash
  }

  public async getIsValidJwk(jwkId: Fr): Promise<boolean> {
    console.log("getIsValidJwk: ", jwkId.toString())
    const emailRegistry = await this.getEmailRegistryContract()
    try {
      const call = await emailRegistry.methods.is_valid_jwk(jwkId).getFunctionCall()
      const rawResult = await this.wallet.simulatePublicCalls([call])
      const valid = rawResult[0]?.[0]?.toBigInt() !== 0n
      console.log("valid: ", valid)
      return valid
    } catch (error) {
      console.log("simulatePublicCalls failed, falling back:", error)
      const valid = await emailRegistry.methods
        .is_valid_jwk(jwkId)
        .simulate({ from: this.admin.getAddress() })
      console.log("valid (fallback): ", valid)
      return valid
    }
  }

  public async getIsAudAllowed(audHash: Fr): Promise<boolean> {
    const emailRegistry = await this.getEmailRegistryContract()
    try {
      const call = await emailRegistry.methods.is_aud_allowed(audHash).getFunctionCall()
      const rawResult = await this.wallet.simulatePublicCalls([call])
      return rawResult[0]?.[0]?.toBigInt() !== 0n
    } catch (error) {
      console.log("simulatePublicCalls failed, falling back:", error)
      const result = await emailRegistry.methods
        .is_aud_allowed(audHash)
        .simulate({ from: this.admin.getAddress() })
      return result !== 0n
    }
  }

  public async decodeEmail(processedJwt: JwtInput) {
    const decoder = new TextDecoder()
    const nullIndex = processedJwt.email_bytes.indexOf(0)
    const cleanBytes =
      nullIndex === -1 ? processedJwt.email_bytes : processedJwt.email_bytes.slice(0, nullIndex)
    return decoder.decode(cleanBytes)
  }

  private async getPreEmailHash(email: string) {
    const emailBytes = stringToFixedByteArray(email, EMAIL_LEN)
    const emailFields = bytesToFields(emailBytes)
    const preEmailHash = poseidon2Hash(emailFields)
    return preEmailHash
  }
}
