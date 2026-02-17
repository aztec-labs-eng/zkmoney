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
  computeAddress,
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
import { TxEffect, TxHash } from "@aztec/stdlib/tx"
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
import { PaylinkProcessorFactory } from "./paylink/PaylinkProcessorFactory.js"
import { CommitmentInput, ClaimInput, PaylinkClaimParams } from "./paylink/types.js"
import { PayToEmailService } from "./PayToEmailService.js"
import { ZKPEscrowService } from "./ZKPEscrowService.js"
import { JwtInput } from "../email/utils.js"
import { TwitterZKTLSService, TwitterAttestationData } from "./TwitterZKTLSService.js"
import { ParsedHashingData } from "../twitter/att_verifier_parsing/src/types.js"

const DOMAIN = "https://claim.zk.money"

const CONTRACT_CLASS_IDS = {
  email: new Fr(0x0n),
  zkp_name: new Fr(0x0n),
  twitter: Fr.fromString("0x09f047e5a3e6973e998688d40e276f6f1842ec0541fc5f68b4eef466d186d43b"),
}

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
// These should match the contract name type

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
  private registryAddress?: AztecAddress // For email and identity verification
  public escrowAddress?: AztecAddress // For escrow contracts
  public txEffect?: TxEffect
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
    registryAddress?: AztecAddress,
    storageClient?: PaylinkStorageClient,
  ) {
    super(wallet)
    this.sender = sender
    this.tokenService = tokenService
    this.contractService = contractService
    this.registryAddress = registryAddress
    this.storageClient = storageClient || new PaylinkStorageClient()
  }

  /**
   * Compute commitment hash for a paylink based on its type
   * Delegates to the appropriate processor (email, name, twitter)
   * @param paylinkType - The type of paylink ("email", "zkp_name", "twitter")
   * @param input - Type-specific input (email string, {firstName, lastName}, username string)
   * @returns Promise resolving to the commitment hash as Fr
   *
   * @example
   * // Email
   * const emailHash = await service.computeCommitmentHash("email", "user@example.com")
   *
   * // Name
   * const nameHash = await service.computeCommitmentHash("zkp_name", { firstName: "Alice", lastName: "Smith" })
   *
   * // Twitter
   * const twitterHash = await service.computeCommitmentHash("twitter", "username")
   */
  public async computeCommitmentHash(
    paylinkType: PaylinkType,
    input: CommitmentInput,
  ): Promise<FieldLike> {
    const processor = PaylinkProcessorFactory.create(paylinkType)
    return await processor.computeCommitmentHash(input)
  }

  /**
   * Get the contract name for a given paylink type
   * @param paylinkType - The type of paylink
   * @returns The contract name
   */
  public getContractNameForType(paylinkType: PaylinkType): ContractName {
    const processor = PaylinkProcessorFactory.create(paylinkType)
    return processor.getContractName()
  }

  /**
   * Get constructor arguments for a paylink contract
   * Different contract types have different constructor signatures
   * @param paylinkType - The type of paylink
   * @param args - The paylink initialization parameters
   * @returns Array of constructor arguments in the correct order
   */
  public getConstructorArgs(paylinkType: PaylinkType, args: PaylinkInitParams): unknown[] {
    const processor = PaylinkProcessorFactory.create(paylinkType)
    return processor.getConstructorArgs(args)
  }

  /**
   * Prepare claim inputs for a given paylink type
   * @param paylinkType - The type of paylink
   * @param proof - The proof data
   * @returns Promise resolving to prepared claim inputs
   */
  public async prepareClaimInputs(paylinkType: PaylinkType, proof: ClaimInput): Promise<unknown> {
    const processor = PaylinkProcessorFactory.create(paylinkType)
    return await processor.prepareClaimInputs(proof)
  }

  /**
   * Get the appropriate claim service for a paylink type
   * @param paylinkType - The type of paylink
   * @returns The claim service instance
   */
  private getClaimService(
    paylinkType: PaylinkType,
    // ): PayToEmailService | ZKPEscrowService | TwitterZKTLSService {
  ): TwitterZKTLSService {
    switch (paylinkType) {
      // case "email":
      //   if (!this.registryAddress) {
      //     throw new Error("Registry address is required for email paylinks")
      //   }
      //   return new PayToEmailService(
      //     this.wallet,
      //     this.sender,
      //     this.tokenService,
      //     this.registryAddress,
      //   )

      // case "zkp_name":
      //   if (!this.registryAddress) {
      //     throw new Error("Registry address is required for zkp_name paylinks")
      //   }
      //   return new ZKPEscrowService(
      //     this.wallet,
      //     this.sender,
      //     this.tokenService,
      //     this.registryAddress,
      //   )

      case "twitter":
        return new TwitterZKTLSService(this.wallet, this.sender, this.tokenService)

      default:
        throw new Error(`Unsupported paylink type: ${paylinkType}`)
    }
  }

  /**
   * Claim a paylink by routing to the appropriate service based on type
   * Orchestrates the claim process by delegating to child services
   * @param paylinkType - The type of paylink ("email", "zkp_name", "twitter")
   * @param claimParams - Common claim parameters (secret, addresses, recipient)
   * @param proof - Type-specific proof data (JWT for email, zkPassport for name, zkTLS for twitter)
   * @returns Promise resolving to transaction result
   *
   * @example
   * // Email claim
   * await paylinkService.claimPaylink("email", {
   *   secret: "0x...",
   *   senderAddress: "0x...",
   *   initHash: "0x...",
   *   tokenAddress: "0x...",
   *   recipient: recipientAccount,
   * }, emailJwtProof)
   */
  public async claimPaylink(
    paylinkType: PaylinkType,
    claimParams: PaylinkParams,
    proof: ClaimInput,
    tokenAddress: AztecAddress, // TODO: this is a placeholder
  ): Promise<{ txPromise: Promise<{ txHash: string }>; txHash: Promise<string> }> {
    // Get contract name + artifact for this paylink type
    const contractName = this.getContractNameForType(paylinkType)
    const artifact = await this.contractService.getArtifactForContract(contractName)
    const classID = CONTRACT_CLASS_IDS[paylinkType as keyof typeof CONTRACT_CLASS_IDS]

    // Register the contract to get its address (constant for all types)
    const contractAddress = await this.registerPaylinkContract(
      claimParams.secret,
      claimParams.initHash,
      classID,
      artifact,
    )
    this.escrowAddress = contractAddress

    // Create ContractBase instance for consuming the note
    const contractInstance = Contract.at(contractAddress, artifact, this.wallet)

    // Consume the note first — required before claiming (constant for all paylink types)
    await this.consumeNote(
      contractInstance,
      claimParams.ciphertext,
      new TxHash(Fr.fromString(claimParams.txHash)),
    )

    // Prepare the proof data using the processor
    const preparedProof = await this.prepareClaimInputs(paylinkType, proof)

    // Get the appropriate service and call claimPayment
    const service = this.getClaimService(paylinkType)

    const options = this.wallet.getDefaultSendOptions(this.sender.getAddress())

    const result = await service.claimPayment(
      claimParams.secret,
      claimParams.initHash,
      tokenAddress,
      preparedProof as any,
      this.sender,
      options,
    )

    // Store the contract address from the service for later use
    this.escrowAddress = service.contractAddress

    return result
  }

  // TODO: this is going to take alot of work to clean up and not just be happy path
  public async createPaylinkContract(args: PaylinkInitParams, paylinkType: PaylinkType) {
    // Get the correct contract name for this paylink type
    const escrowtype = this.getContractNameForType(paylinkType)

    // create the contract instance
    const { instance, secret, artifact } = await this.getContractInstance(args, escrowtype)

    console.log("instance: ", instance)

    // register the contract
    await this.wallet.registerContract(instance, artifact, secret)

    // create the auth witness
    const authwit = await this.tokenService.constructTransferCallAuthwit(
      this.asset, // this will be fine in prod once the address is set
      args.amount,
      this.sender.getAddress(),
      instance.address,
      args.token, // PLACEHOLDER
    )

    const contract = Contract.at(instance.address, artifact, this.wallet)

    // Get the constructor arguments based on paylink type
    // Different contracts have different signatures (e.g., Twitter doesn't need registry_address)
    const constructorArgs = this.getConstructorArgs(paylinkType, args)
    const interaction = contract.methods.constructor(...constructorArgs)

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
      paylinkType: paylinkType,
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

    console.log("classID: ", instance.currentContractClassId)

    return { instance, secret, artifact }
  }

  public async getContractAddress(
    paylinkType: PaylinkType,
    initHash: Fr,
    contractSecret: Fr,
  ): Promise<AztecAddress> {
    const classID = CONTRACT_CLASS_IDS[paylinkType as keyof typeof CONTRACT_CLASS_IDS]
    if (!classID) {
      throw new Error(`Unsupported paylink type: ${paylinkType}`)
    }
    console.log("classID: ", classID)

    const partialAddress = await poseidon2HashWithSeparator(
      [classID, initHash],
      GeneratorIndex.PARTIAL_ADDRESS,
    )

    // Derive public keys from secret
    const publicKeys = (await deriveKeys(contractSecret)).publicKeys

    // Compute contract address
    const contractAddress = await computeAddress(publicKeys, partialAddress)

    return contractAddress
  }

  // // Given: contract address, contract secret, constructor txHash
  public async isPaylinkClaimed(
    paylinkType: PaylinkType, //TODO: change to enum
    initHash: Fr,
    contractSecret: Fr,
    constructorTxHash: TxHash,
  ): Promise<boolean> {
    // TODO: abstract this, generate the address
    const contractAddress = await this.getContractAddress(paylinkType, initHash, contractSecret)

    // 1. Get note hash [0] from constructor transaction
    this.txEffect = (await this.wallet.node.getTxEffect(constructorTxHash))?.data
    const paylinkNoteHash = this.txEffect?.noteHashes[0] // First note hash is PaylinkNote!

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
    if (!this.txEffect) {
      const indexTxEffect = await this.wallet.node.getTxEffect(txHash)
      assert(indexTxEffect, "No tx effect data found")
      this.txEffect = indexTxEffect.data
    }
    const messageContext = MessageContext.fromTxEffectAndRecipient(
      this.txEffect,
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

    // TODO: Who is paying for this will need to be specified
    const txRequest = await this.sender.createTxExecutionRequest(executionPayload, gasSettings, {
      txNonce: Fr.random(),
      cancellable: false,
      feePaymentMethodOptions: AccountFeePaymentMethodOptions.PREEXISTING_FEE_JUICE,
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
    console.log("hashEncoded: ", hashEncoded)
    const keyEncoded = PaylinkService.toBase58(aesKey)
    console.log("keyEncoded: ", keyEncoded)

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
