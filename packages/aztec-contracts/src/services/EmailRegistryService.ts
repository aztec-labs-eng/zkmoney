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
  simulatePublicCall,
} from "../utils/index.js"
import { DEFAULT_CONTRACTS } from "./index.js"
import { ServiceBase } from "./ServiceBase.js"
import { assert } from "ts-essentials"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { BaseAccount } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { DeployOptions, SendInteractionOptions, SentTx } from "@aztec/aztec.js/contracts"
import { TxExecutionRequest } from "@aztec/stdlib/tx"
import { Fr } from "@aztec/aztec.js/fields"

export const JWK_UPDATE_INTERVAL = 60 * 60 * 1000 // 1 hour

export class EmailRegistryService extends ServiceBase {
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
    options?: SendInteractionOptions,
    emailTxRequest?: TxExecutionRequest,
  ): Promise<EmailTransactionResult> {
    const emailRegistry = await this.getEmailRegistryContract()

    console.log("Email registry:", emailRegistry.address.toString())
    assert(emailRegistry, "Email registry not found")

    this.emitInit()

    try {
      console.log("Updating JWK IDs...")
      await this.updateContractJWK_ID(false)

      console.log("JWK IDs updated, retrying validation...")
      const isNowValid = await this.simulatePublicIsValidJwk(Fr.fromString(input.jwk_id))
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
    const sendOptions = options ?? (await this.wallet.getDefaultSendOptions(account.getAddress()))
    console.log("sendOptions", sendOptions)

    const initFn = async () => {
      let tx: SentTx
      if (emailTxRequest) {
        const provenTx = await this.wallet.pxe.proveTx(emailTxRequest)
        const txObj = await provenTx.toTx()
        await this.wallet.node.sendTx(txObj)
        tx = new SentTx(this.wallet.node, async () => txObj.getTxHash())
      } else {
        console.log("calling add_email...")
        const call = emailRegistry.methods.add_email(encodeJwtInput(input))
        console.log("calling send...")
        tx = call.send(sendOptions)
      }
      return { tx, email }
    }

    const buildResult = async ({ txHash, email }: Record<string, unknown>) => {
      await this.emailRegistryStoreClient.sendSubHashToBackend(preEmailHash, subHash)
      return { txHash: txHash as string, email: email as string }
    }

    return this.sendAndWait(initFn, buildResult)
  }

  public async changeEmail(
    currentEmail: string,
    input: JwtInput,
    preEmailHash: bigint,
    subHash: bigint,
    account: ObsidionAccount | BaseAccount,
    options?: SendInteractionOptions,
  ): Promise<EmailTransactionResult> {
    const emailRegistry = await this.getEmailRegistryContract()

    this.emitInit()

    console.log("Starting email change...")
    console.log("Account address:", account.getAddress().toString())

    const oldEmailHash = await this.getEmailHash(currentEmail)
    const email = await this.decodeEmail(input)

    const sendOptions = options ?? (await this.wallet.getDefaultSendOptions(account.getAddress()))

    const initFn = async () => {
      const call = emailRegistry.methods.change_email(oldEmailHash, encodeJwtInput(input))
      const tx = call.send(sendOptions)
      return { tx, email }
    }

    const buildResult = async ({ txHash, email }: Record<string, unknown>) => {
      console.log("Updating email in registry...")
      await this.emailRegistryStoreClient.sendSubHashToBackend(preEmailHash, subHash)
      return { txHash: txHash as string, email: email as string }
    }

    return this.sendAndWait(initFn, buildResult)
  }

  public async removeEmail(
    email: string,
    account: ObsidionAccount | BaseAccount,
    options?: SendInteractionOptions,
  ): Promise<EmailRemoveTransactionResult> {
    this.emitInit()

    const emailRegistry = await this.getEmailRegistryContract()
    const emailHash = await this.getEmailHash(email)
    const sendOptions = options ?? (await this.wallet.getDefaultSendOptions(account.getAddress()))

    const initFn = async () => {
      const tx = emailRegistry.methods.remove_email(emailHash).send(sendOptions)
      return { tx }
    }

    const buildResult = ({ txHash }: Record<string, unknown>) => ({ txHash: txHash as string })

    return this.sendAndWait(initFn, buildResult)
  }

  public async removeEmailWithProof(
    input: JwtInput,
    account: ObsidionAccount | BaseAccount,
    options?: SendInteractionOptions,
  ): Promise<EmailRemoveTransactionResult> {
    const emailRegistry = await this.getEmailRegistryContract()

    this.emitInit()

    const sendOptions = options ?? (await this.wallet.getDefaultSendOptions(account.getAddress()))
    console.log("sendOptions", sendOptions)

    const initFn = async () => {
      const tx = emailRegistry.methods
        .remove_email_with_proof(encodeJwtInput(input))
        .send(sendOptions)
      return { tx }
    }

    const buildResult = ({ txHash }: Record<string, unknown>) => ({ txHash: txHash as string })

    return this.sendAndWait(initFn, buildResult)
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

      const contractAddress = await this.getContractAddress()
      const artifact = await this.contractService.getArtifactForContract(this.contractName)

      // Use simulatePublicCall for faster execution
      const rawResult = await simulatePublicCall(
        this.wallet,
        artifact,
        "get_associated_address(Field)",
        contractAddress,
        [emailHash],
      )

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
      console.log("simulatePublicCall failed, falling back to contract instance method:", error)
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

  public async updateContractJWK_ID(init?: boolean, options?: SendInteractionOptions) {
    console.log("updateContractJWK_ID...")
    const hashFields = await this.fetchGooglePublicKeys()
    const emailRegistry = await this.getEmailRegistryContract()

    const sendOptions =
      options ?? (await this.wallet.getDefaultSendOptions(this.admin.getAddress()))

    // Check each hash and add if not already whitelisted
    for (const hash of hashFields) {
      let valid = false

      valid = await this.simulatePublicIsValidJwk(hash)

      if (!valid) {
        const tx = emailRegistry.methods.add_jwk(hash).send(sendOptions)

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

  public async is_valid_jwk(jwkId: Fr): Promise<boolean> {
    const emailRegistry = await this.getEmailRegistryContract()
    let valid

    valid = await this.simulatePublicIsValidJwk(jwkId)

    return valid
  }

  private async removeOldJWK_ID(googlePublicKeys: Fr[], options?: SendInteractionOptions) {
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

        isStillValid = await this.simulatePublicIsValidJwk(Fr.fromString(storedJwkId))

        const sendOptions =
          options ?? (await this.wallet.getDefaultSendOptions(this.admin.getAddress()))

        if (isStillValid) {
          console.log("removing", storedJwkId)
          const tx = emailRegistry.methods.remove_jwk(Fr.fromString(storedJwkId)).send(sendOptions)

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

  public async addAudToContract(options?: SendInteractionOptions) {
    console.log("addAudToContract...")
    const audHashFr = Fr.fromString(processAud(this.googleClientId))

    const sendOptions =
      options ?? (await this.wallet.getDefaultSendOptions(this.admin.getAddress()))

    try {
      // Check if aud is already in the contract using simulatePublicCall
      let isAudInContract = false
      try {
        const contractAddress = await this.getContractAddress()
        const artifact = await this.contractService.getArtifactForContract(this.contractName)
        const rawResult = await simulatePublicCall(
          this.wallet,
          artifact,
          "is_aud_allowed(Field)",
          contractAddress,
          [audHashFr],
        )
        isAudInContract = rawResult[0]?.[0]?.toBigInt() !== 0n
      } catch (simError) {
        console.log("simulatePublicCall failed, falling back:", simError)
        const emailRegistry = await this.getEmailRegistryContract()
        isAudInContract = await emailRegistry.methods
          .is_aud_allowed(audHashFr)
          .simulate({ from: this.admin.getAddress() })
      }

      if (isAudInContract) {
        console.log("Aud already in contract")
        return
      }

      const emailRegistry = await this.getEmailRegistryContract()
      const tx = emailRegistry.methods.add_aud(audHashFr).send(sendOptions)
      await tx.wait({
        timeout: TESTNET_TIMEOUT,
      })
      console.log("Aud added to contract")
    } catch (error) {
      console.error("Error adding aud to contract:", error)
    }
  }

  public async removeAudFromContract(aud: string, options?: SendInteractionOptions) {
    const emailRegistry = await this.getEmailRegistryContract()

    const sendOptions =
      options ?? (await this.wallet.getDefaultSendOptions(this.admin.getAddress()))
    try {
      const tx = emailRegistry.methods.remove_aud(Fr.fromString(processAud(aud))).send(sendOptions)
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
  async deployEmailRegistry(options?: DeployOptions) {
    console.log("Deploying new registry contract...")
    const deployed = await this.deployContract(this.admin, [this.admin.getAddress()], options)
    console.log("Email registry deployed to address:", deployed?.address)
    return deployed as EmailRegistryContract
  }

  async deployEmailRegistryAndInitialize(options?: SendInteractionOptions) {
    console.log("Deploying and initializing Email Registry contract...")
    // Deploy the contract
    const emailRegistry = await this.deployEmailRegistry(options)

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

  async getPreEmailHash(email: string) {
    const emailBytes = stringToFixedByteArray(email, EMAIL_LEN)
    const emailFields = bytesToFields(emailBytes)
    const preEmailHash = poseidon2Hash(emailFields)
    return preEmailHash
  }

  private async simulatePublicIsValidJwk(jwkId: Fr): Promise<boolean> {
    console.log("simulatePublicIsValidJwk: ", jwkId.toString())
    try {
      const contractAddress = await this.getContractAddress()
      const artifact = await this.contractService.getArtifactForContract(this.contractName)
      const rawResult = await simulatePublicCall(
        this.wallet,
        artifact,
        "is_valid_jwk(Field)",
        contractAddress,
        [jwkId],
      )
      const valid = rawResult[0]?.[0]?.toBigInt() !== 0n
      console.log("valid: ", valid)
      return valid
    } catch (error) {
      console.log("simulatePublicCall failed, falling back:", error)
      const emailRegistry = await this.getEmailRegistryContract()
      const valid = await emailRegistry.methods
        .is_valid_jwk(jwkId)
        .simulate({ from: this.admin.getAddress() })
      console.log("valid (fallback): ", valid)
      return valid
    }
  }

  public async decodeEmail(processedJwt: JwtInput) {
    const decoder = new TextDecoder()
    const nullIndex = processedJwt.email_bytes.indexOf(0)
    const cleanBytes =
      nullIndex === -1 ? processedJwt.email_bytes : processedJwt.email_bytes.slice(0, nullIndex)
    return decoder.decode(cleanBytes)
  }
}
