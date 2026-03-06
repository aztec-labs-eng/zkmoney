// This is an MVP for a service that will be used for all the repeatable
// boilerplate code for all the different paylink types

import { Account } from "@aztec/aztec.js/account"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase } from "./ServiceBase.js"
import { TokenService } from "./TokenService.js"
import { FieldLike } from "@aztec/aztec.js/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { ContractService, DEFAULT_CONTRACTS } from "./contractService/index.js"
import { ContractName } from "./contractService/types.js"
import {
  computeContractAddressFromInstance,
  ContractInstance,
  getContractClassFromArtifact,
  getContractInstanceFromInstantiationParams,
} from "@aztec/stdlib/contract"
import { Fr } from "@aztec/aztec.js/fields"
import {
  computeAppNullifierHidingKey,
  deriveKeys,
  deriveMasterNullifierHidingKey,
} from "@aztec/stdlib/keys"
import { TxReceipt } from "@aztec/aztec.js/tx"
import { Contract, ContractBase, ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import { AuthWitness } from "@aztec/aztec.js/authorization"
import { GasSettings } from "@aztec/stdlib/gas"
import { AccountFeePaymentMethodOptions } from "@aztec/entrypoints/account"
import { ProvenTx } from "../obsidion/ObsidionWalletTest.js"
import { DomainSeparator, PRIVATE_LOG_CIPHERTEXT_LEN } from "@aztec/constants"
import { TxEffect, TxHash, Capsule } from "@aztec/stdlib/tx"
import { MessageContext } from "@aztec/stdlib/logs"
import assert from "assert"
import { Aes128 } from "@aztec/foundation/crypto/aes128"
import { randomBytes } from "@aztec/foundation/crypto/random"
import { Buffer } from "buffer"
import { PaylinkStorageClient } from "./PaylinkStorageClient.js"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { siloNullifier } from "@aztec/stdlib/hash"
import { MerkleTreeId } from "@aztec/stdlib/trees"
import { PayLinkAsset } from "./paylink/types.js"
import { PaylinkProcessorFactory } from "./paylink/PaylinkProcessorFactory.js"
import { CommitmentInput, ClaimInput } from "./paylink/types.js"
import { PayToEmailService, type L1BridgeParams } from "./PayToEmailService.js"
import { ZKPEscrowService } from "./ZKPEscrowService.js"
import { TwitterZKTLSService } from "./TwitterZKTLSService.js"
import { hashAndTruncate } from "../utils/helper.js"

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
  private sender: Account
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
    sender: Account,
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
    paylinkType: ContractName,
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
  public getContractNameForType(paylinkType: ContractName): ContractName {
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
  public getConstructorArgs(paylinkType: ContractName, args: PaylinkInitParams): unknown[] {
    // TODO: we can probs do the same here for the other paylink types to make it cleaner.
    // with the paylink type as a key
    // Validate input parameters
    assert(typeof args.amount === "bigint", "amount must be a bigint")
    assert(args.amount > 0n, "amount must be greater than 0")
    assert(args.hash !== undefined && args.hash !== null, "hash must be provided")
    assert(args.token !== undefined && args.token !== null, "token must be provided")
    assert(typeof args.from_claimable === "bigint", "from_claimable must be a bigint")
    assert(args.from_claimable >= 0n, "from_claimable must be non-negative")
    assert(typeof args.until_claimable === "bigint", "until_claimable must be a bigint")
    assert(args.until_claimable >= 0n, "until_claimable must be non-negative")
    assert(
      args.until_claimable > args.from_claimable,
      "until_claimable must be greater than from_claimable",
    )

    const processor = PaylinkProcessorFactory.create(paylinkType)
    return processor.getConstructorArgs(args)
  }

  // TODO: write tests for this
  /**
   * Prepare claim inputs for a given paylink type
   * @param paylinkType - The type of paylink
   * @param proof - The proof data
   * @returns Promise resolving to prepared claim inputs
   */
  public async prepareClaimInputs(paylinkType: ContractName, proof: ClaimInput): Promise<unknown> {
    const processor = PaylinkProcessorFactory.create(paylinkType)
    return await processor.prepareClaimInputs(proof)
  }

  /**
   * Get the appropriate claim service for a paylink type
   * @param paylinkType - The type of paylink
   * @returns The claim service instance
   */
  private getClaimService(
    paylinkType: ContractName,
  ): PayToEmailService | ZKPEscrowService | TwitterZKTLSService {
    switch (paylinkType) {
      case DEFAULT_CONTRACTS.paylinkEmail:
        if (!this.registryAddress) {
          throw new Error("Registry address is required for email paylinks")
        }
        return new PayToEmailService(
          this.wallet,
          this.sender,
          this.tokenService,
          this.registryAddress,
        )

      case DEFAULT_CONTRACTS.zkpEscrow:
        return new ZKPEscrowService(
          this.wallet,
          this.sender,
          this.registryAddress ?? AztecAddress.ZERO, // TODO: placeholder, dunno if we need
        )

      case DEFAULT_CONTRACTS.twitterTLS:
        return new TwitterZKTLSService(this.wallet, this.sender)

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
    paylinkType: ContractName,
    claimParams: PaylinkParams,
    proof: ClaimInput,
    tokenAddress: AztecAddress, // TODO: this is a placeholder
    bridgeParams?: L1BridgeParams,
  ): Promise<{
    txPromise: Promise<{ txHash: string; receipt: TxReceipt }>
    txHash: Promise<string>
  }> {
    // Get contract name + artifact for this paylink type

    const contractInstance = await this.reconstructPaylinkContractAndConsumeNote(
      paylinkType,
      claimParams.secret,
      claimParams.initHash,
      claimParams.ciphertext,
      new TxHash(Fr.fromString(claimParams.txHash)),
    )

    await this.tokenService.fetchTokenInformation(tokenAddress.toString())

    // Prepare the proof data using the processor
    const preparedProof = await this.prepareClaimInputs(paylinkType, proof)

    // Get the appropriate service and call claimPayment
    const service = this.getClaimService(paylinkType)

    const options = this.wallet.getDefaultSendOptions(this.sender.getAddress())

    const result = await (service as any).claimPayment(
      contractInstance,
      tokenAddress,
      preparedProof as any,
      this.sender,
      options,
      bridgeParams,
    )

    // Store the contract address from the service for later use
    this.escrowAddress = service.contractAddress

    return result
  }

  public async reconstructPaylinkContractAndConsumeNote(
    paylinkType: ContractName,
    secret: Fr,
    initHash: Fr,
    ciphertext: Fr[],
    txHash: TxHash,
  ): Promise<ContractBase> {
    const isUnifiedContract = paylinkType === DEFAULT_CONTRACTS.paylinkEmail
    const contractName = isUnifiedContract ? paylinkType : this.getContractNameForType(paylinkType)
    const artifact = await this.contractService.getArtifactForContract(contractName)

    // Register the contract to get its address (constant for all types)
    const contractAddress = await this.registerPaylinkContract(secret, initHash, artifact)
    this.escrowAddress = contractAddress

    // Create ContractBase instance for consuming the note
    const contractInstance = Contract.at(contractAddress, artifact, this.wallet)

    // Consume the note first — required before claiming (constant for all paylink types)
    await this.consumeNote(contractInstance, ciphertext, txHash)

    return contractInstance
  }

  /**
   * Refund a paylink during the grace period, before the claim window opens (now < from_claimable)
   * Routes to the appropriate leaf service based on paylink type
   */
  public async refundPaylink(
    paylinkType: ContractName,
    secret: Fr,
    initHash: Fr,
    tokenAddress: AztecAddress,
    ciphertext: Fr[],
    txHash: TxHash,
    gracePeriod: boolean,
    options?: MethodOptions,
    l1Recipient?: EthAddress,
  ) {
    const contractInstance = await this.reconstructPaylinkContractAndConsumeNote(
      paylinkType,
      secret,
      initHash,
      ciphertext,
      txHash,
    )

    const initFn = async () => {
      let interaction: ContractFunctionInteraction
      if (l1Recipient) {
        // L1 refund path: exit tokens to L1 via bridge
        if (gracePeriod) {
          interaction = contractInstance.methods.refund_pre_claim_l1!(l1Recipient)
        } else {
          interaction = contractInstance.methods.refund_post_claim_l1!(l1Recipient)
        }
      } else {
        // L2 refund path: transfer tokens back on L2
        if (gracePeriod) {
          interaction = contractInstance.methods.refund_pre_claim_l2!()
        } else {
          interaction = contractInstance.methods.refund_post_claim_l2!()
        }
      }
      //simualte
      const sim = await interaction.simulate({ from: this.sender.getAddress() })
      return { interaction }
    }

    const sendOptions = await this.getSendOptions(this.sender.getAddress(), options)

    const buildResult = ({ txHash }: Record<string, unknown>) => ({ txHash: txHash as string })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions: { ...sendOptions, from: this.sender.getAddress() },
      profile: options?.profile,
    })
  }

  // TODO: this is going to take alot of work to clean up and not just be happy path
  public async createPaylinkContract(args: PaylinkInitParams, paylinkType: ContractName) {
    // For unified contracts (paylinkEmail), use the type directly as the contract name
    // and specify the initializer method name (deposit_l2 instead of constructor)
    const isUnifiedContract = paylinkType === DEFAULT_CONTRACTS.paylinkEmail
    const escrowtype = isUnifiedContract ? paylinkType : this.getContractNameForType(paylinkType)
    const initializerName = isUnifiedContract ? "deposit_l2" : undefined

    // Use the processor to get the correctly-ordered constructor args for this paylink type
    const constructorArgs = this.getConstructorArgs(paylinkType, args)

    // create the contract instance using the processor-derived constructor args
    const { instance, secret, artifact } = await this.getContractInstance(
      escrowtype,
      constructorArgs,
      initializerName,
    )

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

    const interaction = isUnifiedContract
      ? contract.methods.deposit_l2!(...constructorArgs)
      : contract.methods.constructor(...constructorArgs)

    const { provenTx, ciphertext } = await this.proveAndExtractCiphertext(interaction, authwit)

    // send the transaction
    const sentTx = provenTx.send()

    // TODO: will have to do the good ole promise chain here
    const tx = await sentTx

    const txHash = tx.txHash.toString()

    // once we get the txHash and the transaction is mined, we can create the paylink

    // TODO: app attest wooo
    const appAttest = "TODO"

    // TODO: how much of this is dealt with on the frontend?
    // we can just return the paylink params
    const paylinkParams: PaylinkParams = {
      secret: secret,
      initHash: instance.initializationHash,
      txHash: txHash, // TODO: this is the txHash of the constructor transaction
      paylinkType: paylinkType,
      amount: args.amount,
      ciphertext: ciphertext,
      appAttest: appAttest,
    }

    return paylinkParams
  }

  /**
   * Create an L1 paylink contract instance.
   * Registers the contract, sends deposit_l1 with capsule containing
   * derivation_index and message_leaf_index, and returns PaylinkParams.
   */
  public async createL1PaylinkContract(
    args: PaylinkInitParams & { sender_hash: Fr },
    paylinkType: ContractName,
    capsuleParams: { derivationIndex: bigint; messageLeafIndex: bigint },
  ) {
    const isUnifiedContract = paylinkType === DEFAULT_CONTRACTS.paylinkEmail
    const escrowtype = isUnifiedContract ? paylinkType : this.getContractNameForType(paylinkType)

    const constructorArgs = [
      args.amount,
      args.hash,
      args.from_claimable,
      args.until_claimable,
      args.sender_hash,
    ]

    const { instance, secret, artifact } = await this.getContractInstance(
      escrowtype,
      constructorArgs,
      "deposit_l1",
    )

    await this.wallet.registerContract(instance, artifact, secret)

    const contract = Contract.at(instance.address, artifact, this.wallet)

    const L1_DEPOSIT_CAPSULE_SLOT = 0xd3b051a1n
    const capsule = new Capsule(instance.address, new Fr(L1_DEPOSIT_CAPSULE_SLOT), [
      new Fr(capsuleParams.derivationIndex),
      new Fr(capsuleParams.messageLeafIndex),
    ])

    const sendOptions = await this.wallet.getDefaultSendOptions(this.sender.getAddress())
    const sentTx = await contract.methods.deposit_l1!(...constructorArgs)
      .with({ capsules: [capsule] })
      .send(sendOptions)

    const txHash = sentTx.txHash.toString()

    const paylinkParams: PaylinkParams = {
      secret: secret,
      initHash: instance.initializationHash,
      txHash,
      paylinkType: paylinkType,
      amount: args.amount,
      ciphertext: [],
      appAttest: "TODO",
    }

    return { paylinkParams, instance }
  }

  // For a paylink escrow contract, if we dont want to deploy the contract,
  // we are going to need to create the contract instance that we are going to register in
  // the pxe before sending the initialization transaction
  public async getContractInstance(
    escrowtype: ContractName,
    constructorArgs: unknown[],
    initializerName?: string,
  ) {
    const secret = Fr.random()

    const artifact = await this.contractService.getArtifactForContract(escrowtype)

    const instance = await getContractInstanceFromInstantiationParams(artifact, {
      constructorArgs,
      salt: new Fr(0n),
      publicKeys: (await deriveKeys(secret)).publicKeys,
      ...(initializerName ? { constructorArtifact: initializerName } : {}),
    })

    console.log("classID: ", instance.currentContractClassId)

    return { instance, secret, artifact }
  }

  public async getContractAddress(
    paylinkType: ContractName,
    initHash: Fr,
    contractSecret: Fr,
  ): Promise<AztecAddress> {
    const artifact = await this.contractService.getArtifactForContract(paylinkType)
    const classID = (await getContractClassFromArtifact(artifact)).id
    const publicKeys = (await deriveKeys(contractSecret)).publicKeys

    const preInstance: ContractInstance = {
      currentContractClassId: classID,
      originalContractClassId: classID,
      initializationHash: initHash,
      publicKeys,
      salt: new Fr(0n),
      deployer: AztecAddress.ZERO,
      version: 1,
    }

    return computeContractAddressFromInstance(preInstance)
  }

  // // Given: contract address, contract secret, constructor txHash
  public async isPaylinkClaimed(
    paylinkType: ContractName,
    initHash: Fr,
    contractSecret: Fr,
    constructorTxHash: TxHash,
  ): Promise<boolean> {
    // TODO: abstract this, generate the address
    const contractAddress = await this.getContractAddress(paylinkType, initHash, contractSecret)

    // 1. Get note hash [0] from constructor transaction
    this.txEffect = (await this.wallet.node.getTxEffect(constructorTxHash))?.data
    const paylinkNoteHash = this.txEffect?.noteHashes[0] // First note hash is PaylinkNote!
    // console.log("paylinkNoteHash: ", this.txEffect?.noteHashes)

    // 2. Derive nullifier using contract's keys
    const masterNullifierKey = deriveMasterNullifierHidingKey(contractSecret)
    const nhkApp = await computeAppNullifierHidingKey(masterNullifierKey, contractAddress)

    const innerNullifier = await poseidon2HashWithSeparator(
      [paylinkNoteHash!, nhkApp],
      DomainSeparator.NOTE_NULLIFIER,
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
    const indexTxEffect = await this.wallet.node.getTxEffect(txHash)
    assert(indexTxEffect, "No tx effect data found")
    this.txEffect = indexTxEffect.data
    const messageContext = MessageContext.fromTxEffectAndRecipient(
      this.txEffect,
      escrowContract.address,
    )

    assert(escrowContract.methods, "Contract methods not available")
    await escrowContract.methods.process_message!(
      ciphertext,
      messageContext.toNoirStruct(),
    ).simulate({ from: escrowContract.address })
  }

  public async proveAndExtractCiphertext(
    interaction: ContractFunctionInteraction,
    authWitness: AuthWitness,
  ): Promise<{ provenTx: ProvenTx; ciphertext: Fr[] }> {
    const executionPayload = await interaction.request({ authWitnesses: [authWitness] })

    // TODO: thought we made this part of the wallet?
    const gasSettings = GasSettings.default({
      maxFeesPerGas: await this.wallet.node.getCurrentMinFees(),
    })

    const chainInfo = await this.wallet.getChainInfo()
    // TODO: Who is paying for this will need to be specified
    const txRequest = await this.sender.createTxExecutionRequest(
      executionPayload,
      gasSettings,
      chainInfo,
      {
        txNonce: Fr.random(),
        cancellable: false,
        feePaymentMethodOptions: AccountFeePaymentMethodOptions.PREEXISTING_FEE_JUICE, //TODO: this will not be the case in prod
      },
    )

    const txProvingResult = await this.wallet.pxe.proveTx(txRequest, [this.sender.getAddress()])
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
    const hash = hashAndTruncate(encryptedData)

    // Send encrypted data to backend service
    await this.storageClient.storePaylink(hash, encryptedData.toString("base64"))

    // Encode hash and AES key for URL
    const hashEncoded = Buffer.from(hash, "hex").toString("base64")
    const keyEncoded = aesKey.toString("base64")

    // Return URL: claim.zk.money/{hash}#{aesKey}
    return `${DOMAIN}/${hashEncoded}#${keyEncoded}`
  }

  // TODO: should this be static, the stuff returned would be super
  // useful to be in storage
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
    const hashBuffer = Buffer.from(hashEncoded, "base64")
    const hash = hashBuffer.toString("hex")
    const aesKey = Buffer.from(keyEncoded, "base64")

    // Fetch encrypted data from backend
    const client = storageClient || new PaylinkStorageClient()
    const encryptedDataB64 = await client.fetchPaylink(hash)
    const encryptedData = Buffer.from(encryptedDataB64, "base64")

    // Verify hash matches
    const computedHash = hashAndTruncate(encryptedData)
    if (computedHash !== hash) {
      throw new Error("Hash verification failed - hash does not match the data received")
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
}
