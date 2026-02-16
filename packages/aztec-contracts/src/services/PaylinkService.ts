// This is an MVP for a service that will be used for all the repeatable
// boilerplate code for all the different paylink types

import { BaseAccount } from "@aztec/aztec.js/account"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { ServiceBase } from "./ServiceBase.js"
import { TokenService } from "./TokenService.js"
import { FieldLike } from "@aztec/aztec.js/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractService } from "./contractService/index.js"
import { DEFAULT_CONTRACTS } from "./contractService/constants.js"
import { ContractName } from "./contractService/types.js"
import { getContractInstanceFromInstantiationParams } from "@aztec/stdlib/contract"
import { Fr } from "@aztec/aztec.js/fields"
import {
  computeAppNullifierSecretKey,
  deriveKeys,
  deriveMasterNullifierSecretKey,
} from "@aztec/stdlib/keys"
import { frArrayToBase64 } from "../utils/helper.js"
import { Contract, ContractBase, ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import { AuthWitness } from "@aztec/aztec.js/authorization"
import { GasSettings } from "@aztec/stdlib/gas"
import { AccountFeePaymentMethodOptions } from "@aztec/entrypoints/account"
import { ProvenTx } from "../obsidion/ObsidionWalletTest.js"
import { GeneratorIndex, PRIVATE_LOG_CIPHERTEXT_LEN } from "@aztec/constants"
import { TxHash } from "@aztec/stdlib/tx"
import { MessageContext } from "@aztec/stdlib/logs"
import assert from "assert"
import { Aes128 } from "@aztec/foundation/crypto/aes128"
import { sha256 } from "@aztec/foundation/crypto/sha256"
import { randomBytes } from "@aztec/foundation/crypto/random"
import { Buffer } from "buffer"
import { PaylinkStorageClient } from "./PaylinkStorageClient.js"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { siloNullifier } from "@aztec/stdlib/hash"
import { MerkleTreeId } from "@aztec/stdlib/trees"
import { PayLinkAsset } from "./PTENoDeploy.js"

const DOMAIN = "https://claim.zk.money"

export type PaylinkInitParams = {
  // the amount of the paylink
  amount: bigint
  // the hash is what data is being committed to, for alpha this will the email/ name/ H(name, DOB, etc)
  hash: FieldLike
  // the token that is being used for the paylink, for alpha this will be constant
  token: AztecAddress
  // these are the timestamps that the claimer has the claim the paylink
  // within, this also defines the rules on refunds and cancelling the paylink
  from_claimable: bigint
  until_claimable: bigint
  // There may be occassions where the is a paylink where there is not an asssoicated registry
  // contract that is needed to verify some of the data in the proof provided by the claimer.
  registry_address?: AztecAddress
}

// TODO: these can be the hardcoded arifiact keys
export type PaylinkType = "email" | "zkp_name" | "twitter"

export type PaylinkParams = {
  secret: Fr
  initHash: Fr
  txHash: string
  paylinkType: string
  amount: bigint
  ciphertext: Fr[]
  appAttest: string // This is a placeholder
}

export class PaylinkService extends ServiceBase {
  private sender: BaseAccount
  private tokenService: TokenService
  private contractService: ContractService // could also just get it from the singleton
  private storageClient: PaylinkStorageClient
  private asset: PayLinkAsset = {
    name: "USDC",
    symbol: "USDC",
    address: "",
    decimals: 9,
  } // TODO: Should this be hardcoded

  constructor(
    wallet: ObsidionWallet,
    sender: BaseAccount,
    tokenService: TokenService,
    contractService: ContractService,
    storageClient?: PaylinkStorageClient,
  ) {
    super(wallet)
    this.sender = sender
    this.tokenService = tokenService
    this.contractService = contractService
    this.storageClient = storageClient || new PaylinkStorageClient()
  }

  public async commitData()

  // TODO: this is going to take alot of work to clean up and not just be happy path
  public async createPaylinkContract(args: PaylinkInitParams, escrowtype: ContractName) {
    // create the contract instance
    const { instance, secret, artifact } = await this.getContractInstance(args, escrowtype)

    // register the contract
    await this.wallet.registerContract(instance, artifact, secret)

    // create the auth witness
    const authwit = await this.tokenService.constructTransferCallAuthwit(
      this.asset,
      args.amount,
      this.sender.getAddress(),
      instance.address,
    )

    const contract = Contract.at(instance.address, artifact, this.wallet)

    // TODO: depending on the contract type, we wont need the registry_Address argument
    const interaction = contract.methods.constructor(
      args.amount,
      args.hash,
      args.token,
      args.from_claimable,
      args.until_claimable,
      args.registry_address,
    )

    const { provenTx, ciphertext } = await this.proveAndExtractCiphertext(interaction, authwit)

    // send the transaction
    const sentTx = provenTx.send()

    // TODO: will have to do the good ole promise chain here
    const tx = await sentTx.wait()

    const txHash = await sentTx.getTxHash()

    // once we get the txHash and the transaction is mined, we can create the paylink

    // TODO: app attest wooo
    const appAttest = "TODO"

    // TODO: how much of this is dealt with on the frontend?
    // we can just return the paylink params
    const paylinkParams: PaylinkParams = {
      secret: secret,
      initHash: instance.initializationHash,
      txHash: txHash.toString(),
      paylinkType: escrowtype,
      amount: args.amount,
      ciphertext: ciphertext,
      appAttest: appAttest,
    }

    return paylinkParams
  }

  // For a paylink escrow contract, if we dont want to deploy the contract,
  // we are going to need to create the contract instance that we are going to register in
  // the pxe before sending the initialization transaction
  public async getContractInstance(args: PaylinkInitParams, escrowtype: ContractName) {
    const { amount, hash, token, from_claimable, until_claimable, registry_address } = args

    const secret = Fr.random()

    const artifact = await this.contractService.getArtifactForContract(escrowtype)

    const instance = await getContractInstanceFromInstantiationParams(artifact, {
      constructorArgs: [amount, hash, token, from_claimable, until_claimable, registry_address],
      salt: new Fr(0n),
      publicKeys: (await deriveKeys(secret)).publicKeys,
    })

    return { instance, secret, artifact }
  }

  // // Given: contract address, contract secret, constructor txHash
  public async isPaylinkClaimed(
    contractAddress: AztecAddress,
    contractSecret: Fr,
    constructorTxHash: TxHash,
  ): Promise<boolean> {
    // 1. Get note hash [0] from constructor transaction
    const txEffect = await this.wallet.node.getTxEffect(constructorTxHash)
    const paylinkNoteHash = txEffect?.data.noteHashes[0] // First note hash is PaylinkNote!

    // 2. Derive nullifier using contract's keys
    const masterNullifierKey = deriveMasterNullifierSecretKey(contractSecret)
    const nhkApp = await computeAppNullifierSecretKey(masterNullifierKey, contractAddress)
    const innerNullifier = await poseidon2HashWithSeparator(
      [paylinkNoteHash!, nhkApp],
      GeneratorIndex.NOTE_NULLIFIER,
    )
    const siloedNullifier = await siloNullifier(contractAddress, innerNullifier)

    // 3. Check if nullifier exists in the tree
    const [leafIndex] = await this.wallet.node.findLeavesIndexes(
      "latest",
      MerkleTreeId.NULLIFIER_TREE,
      [siloedNullifier],
    )

    return leafIndex?.data !== undefined // true = claimed, false = available
  }

  public async consumeNote(
    escrowContract: ContractBase,
    ciphertext: Fr[],
    txHash: TxHash,
  ): Promise<void> {
    const txEffect = await this.wallet.node.getTxEffect(txHash)
    assert(txEffect, "No tx effect data found")
    const txEffectData = txEffect.data
    const messageContext = MessageContext.fromTxEffectAndRecipient(
      txEffectData,
      escrowContract.address,
    )

    assert(escrowContract.methods, "Contract methods not available")
    await escrowContract.methods.process_message!(
      ciphertext,
      messageContext.toNoirStruct(),
    ).simulate({ from: this.sender.getAddress() })
  }

  public async proveAndExtractCiphertext(
    interaction: ContractFunctionInteraction,
    authWitness: AuthWitness,
  ): Promise<{ provenTx: ProvenTx; ciphertext: Fr[] }> {
    const executionPayload = await interaction.request({ authWitnesses: [authWitness] })

    // TODO: thought we made this part of the wallet?
    const gasSettings = GasSettings.default({
      maxFeesPerGas: await this.wallet.node.getCurrentBaseFees(),
    })

    const txRequest = await this.sender.createTxExecutionRequest(executionPayload, gasSettings, {
      txNonce: Fr.random(),
      cancellable: false,
      feePaymentMethodOptions: AccountFeePaymentMethodOptions.EXTERNAL, // This will be sponsored
    })

    const txProvingResult = await this.wallet.pxe.proveTx(txRequest)
    const provenTx = new ProvenTx(
      this.wallet.node,
      await txProvingResult.toTx(),
      txProvingResult.getOffchainEffects(),
      txProvingResult.stats,
    )

    const ciphertext = provenTx.offchainEffects[0]!.data.slice(2, PRIVATE_LOG_CIPHERTEXT_LEN)

    return { provenTx, ciphertext }
  }

  /**
   * Generate a payment link with encryption and backend storage
   * @param params - Paylink parameters to encode
   * @returns Promise resolving to the payment link URL
   */
  public async generatePaymentLink(params: PaylinkParams): Promise<string> {
    // Generate random 128-bit (16-byte) AES key
    const aesKey = randomBytes(16)

    // Encrypt paylink data
    const encryptedData = await PaylinkService.encryptPaylinkData(params, aesKey)

    // Hash encrypted data and truncate to 112 bits
    const hash = PaylinkService.hashAndTruncate(encryptedData)

    // Send encrypted data to backend service
    await this.storageClient.storePaylink(hash, encryptedData.toString("base64"))

    // Encode hash and AES key for URL
    const hashEncoded = PaylinkService.toBase58(Buffer.from(hash, "hex"))
    const keyEncoded = PaylinkService.toBase58(aesKey)

    // Return URL: claim.zk.money/{hash}#{aesKey}
    return `${DOMAIN}/${hashEncoded}#${keyEncoded}`
  }

  /**
   * Parse and decrypt a payment link URL
   * @param url - The payment link URL
   * @param storageClient - Optional storage client (for testing)
   * @returns Promise resolving to the decrypted paylink params
   */
  public static async parsePaylinkUrl(
    url: string,
    storageClient?: PaylinkStorageClient,
  ): Promise<PaylinkParams> {
    // Parse URL to extract hash and AES key
    const urlObj = new URL(url)
    const pathParts = urlObj.pathname.split("/")
    const hashEncoded = pathParts[pathParts.length - 1]
    const keyEncoded = urlObj.hash.substring(1) // Remove '#' prefix

    if (!hashEncoded || !keyEncoded) {
      throw new Error("Invalid paylink URL format")
    }

    // Decode hash and AES key
    const hashBuffer = PaylinkService.fromBase58(hashEncoded)
    const hash = hashBuffer.toString("hex")
    const aesKey = PaylinkService.fromBase58(keyEncoded)

    // Fetch encrypted data from backend
    const client = storageClient || new PaylinkStorageClient()
    const encryptedDataB64 = await client.fetchPaylink(hash)
    const encryptedData = Buffer.from(encryptedDataB64, "base64")

    // Verify hash matches
    const computedHash = PaylinkService.hashAndTruncate(encryptedData)
    if (computedHash !== hash) {
      throw new Error("Hash verification failed - data may have been tampered with")
    }

    // Decrypt data using AES key from URL fragment
    const paylinkParams = await PaylinkService.decryptPaylinkData(encryptedData, aesKey)

    return paylinkParams
  }

  static encodePaylink(params: PaylinkParams) {
    const { secret, initHash, txHash, paylinkType, amount, ciphertext, appAttest } = params
    const secretStr = secret.toString()
    const initHashStr = initHash.toString()
    const txHashStr = txHash
    const paylinkTypeStr = paylinkType
    const amountStr = amount.toString()
    const ciphertextStr = frArrayToBase64(ciphertext)
    const appAttestStr = appAttest
    const payload = {
      secret: secretStr,
      initHash: initHashStr,
      txHash: txHashStr,
      paylinkType: paylinkTypeStr,
      amount: amountStr,
      ciphertext: ciphertextStr,
      appAttest: appAttestStr,
    }
    return Buffer.from(JSON.stringify(payload)).toString("base64url")
  }

  /**
   * Encrypt paylink data using AES-128-CBC
   * @param data - Data to encrypt (will be JSON stringified)
   * @param aesKey - 16-byte AES key
   * @returns Encrypted data as Buffer
   */
  private static async encryptPaylinkData(data: PaylinkParams, aesKey: Buffer): Promise<Buffer> {
    const aes = new Aes128()
    const iv = randomBytes(16) // 16 bytes for AES-128
    const plaintext = Buffer.from(
      JSON.stringify({
        secret: data.secret.toString(),
        initHash: data.initHash.toString(),
        txHash: data.txHash,
        paylinkType: data.paylinkType,
        amount: data.amount.toString(),
        ciphertext: data.ciphertext.map((fr) => fr.toString()),
        appAttest: data.appAttest,
      }),
    )

    const encrypted = await aes.encryptBufferCBC(plaintext, iv, aesKey)

    // Prepend IV to encrypted data (needed for decryption)
    return Buffer.concat([iv, encrypted])
  }

  /**
   * Decrypt paylink data using AES-128-CBC
   * @param encryptedData - Encrypted data (IV prepended)
   * @param aesKey - 16-byte AES key
   * @returns Decrypted paylink params
   */
  private static async decryptPaylinkData(
    encryptedData: Buffer,
    aesKey: Buffer,
  ): Promise<PaylinkParams> {
    const aes = new Aes128()

    // Extract IV (first 16 bytes) and ciphertext
    const iv = encryptedData.subarray(0, 16)
    const ciphertext = encryptedData.subarray(16)

    const decrypted = await aes.decryptBufferCBC(ciphertext, iv, aesKey)
    const data = JSON.parse(decrypted.toString())

    return {
      secret: Fr.fromString(data.secret),
      initHash: Fr.fromString(data.initHash),
      txHash: data.txHash,
      paylinkType: data.paylinkType,
      amount: BigInt(data.amount),
      ciphertext: data.ciphertext
        ? data.ciphertext.map((frStr: string) => Fr.fromString(frStr))
        : [],
      appAttest: data.appAttest,
    }
  }

  /**
   * Hash encrypted data and truncate to 112 bits (14 bytes)
   * @param encryptedData - Encrypted data to hash
   * @returns Truncated hash as hex string
   */
  private static hashAndTruncate(encryptedData: Buffer): string {
    const hash = sha256(encryptedData)
    // Truncate to 112 bits (14 bytes)
    const truncated = hash.subarray(0, 14)
    return truncated.toString("hex")
  }

  /**
   * Encode buffer to base58
   * @param buffer - Buffer to encode
   * @returns Base58 encoded string
   */
  private static toBase58(buffer: Buffer): string {
    // For now, using base64url as a placeholder
    // TODO: Replace with proper base58 encoding
    return buffer.toString("base64url")
  }

  /**
   * Decode base58 string to buffer
   * @param str - Base58 encoded string
   * @returns Decoded buffer
   */
  private static fromBase58(str: string): Buffer {
    // For now, using base64url as a placeholder
    // TODO: Replace with proper base58 decoding
    return Buffer.from(str, "base64url")
  }
}
