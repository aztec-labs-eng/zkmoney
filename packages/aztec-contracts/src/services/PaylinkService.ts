// This is an MVP for a service that will be used for all the repeatable
// boilerplate code for all the different paylink types

import { Account } from "@aztec/aztec.js/account"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase } from "./ServiceBase.js"
import { TokenService } from "./TokenService.js"
import { ContractArtifact, FieldLike } from "@aztec/aztec.js/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractService, DEFAULT_CONTRACTS } from "./contractService/index.js"
import { ContractName } from "./contractService/types.js"
import {
  computeContractAddressFromInstance,
  ContractInstance,
  getContractClassFromArtifact,
  getContractInstanceFromInstantiationParams,
} from "@aztec/stdlib/contract"
import { Fr } from "@aztec/aztec.js/fields"
import { deriveKeys } from "@aztec/stdlib/keys"
import { TxReceipt } from "@aztec/aztec.js/tx"
import { Contract, ContractBase, ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import { AuthWitness } from "@aztec/aztec.js/authorization"
import { GasSettings } from "@aztec/stdlib/gas"
import { AccountFeePaymentMethodOptions } from "@aztec/entrypoints/account"
import { ProvenTx } from "../obsidion/ObsidionWalletTest.js"
import { PRIVATE_LOG_CIPHERTEXT_LEN } from "@aztec/constants"
import { TxEffect, TxHash, mergeExecutionPayloads } from "@aztec/stdlib/tx"
import { MessageContext } from "@aztec/stdlib/logs"
import assert from "assert"
import { Aes128 } from "@aztec/foundation/crypto/aes128"
import { randomBytes } from "@aztec/foundation/crypto/random"
import { Buffer } from "buffer"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { siloNullifier } from "@aztec/stdlib/hash"
import { MerkleTreeId } from "@aztec/stdlib/trees"
import { PaylinkProcessorFactory } from "./paylink/PaylinkProcessorFactory.js"
import { CommitmentInput, ClaimInput, type ClaimService } from "./paylink/types.js"
import { PaylinkStorageClient } from "./paylink/PaylinkStorageClient.js"
import { PaylinkEmailClaimService } from "./paylink/claimServices/PaylinkEmailClaimService.js"
import { PaylinkZKPNameClaimService } from "./paylink/claimServices/PaylinkZKPNameClaimService.js"
import { PaylinkTwitterClaimService } from "./paylink/claimServices/PaylinkTwitterClaimService.js"
import { hashAndTruncate } from "../utils/helper.js"
import { Capsule } from "@aztec/stdlib/tx"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { AttestedLedger } from "../attestedLedger/attestedLedger.js"

// Capsule slot constants matching Noir's paylink_note lib
const DEPOSIT_CAPSULE_SLOT = 0x504c5f4445504f534954n // "PL_DEPOSIT"
const CLAIM_CAPSULE_SLOT = 0x504c5f434c41494dn // "PL_CLAIM"
const REFUND_CAPSULE_SLOT = 0x504c5f524546554e44n // "PL_REFUND"

const DOMAIN = "https://claim.zk.money"

/**
 * Expected contract class IDs for each paylink flavor.
 * Computed from the hardcoded artifacts — any mismatch means an unsupported
 * or tampered contract is being instantiated.
 *
 * These must be updated whenever the paylink contracts are recompiled.
 */
export const EXPECTED_PAYLINK_CLASS_IDS: Partial<Record<ContractName, string>> = {
  paylinkEmail: "0x082c9a114b3f9ffd344186681b2cd3d0fae382d1863fa50bdbed8836d2b9cac4",
  paylinkTwitter: "0x0319abf2ad5bb60d4aa1699b5835b1684c8bfd1658c92486eb0cc73ca05b22c6",
  paylinkZKPName: "0x215b101231c306505eeadb07304f4622e49a35060a9fbeec71648c8a2a751931",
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

// These should match the contract name type

export type PaylinkParams = {
  secret: Fr
  initHash: Fr
  txHash: string
  paylinkType: string
  amount: bigint
  ciphertext: Fr[]
}

export class PaylinkService extends ServiceBase {
  private sender: Account
  private tokenService: TokenService
  private contractService: ContractService // could also just get it from the singleton
  private storageClient: PaylinkStorageClient
  private registryAddress?: AztecAddress // For email and identity verification
  private attestedLedger?: AttestedLedger
  public txEffect?: TxEffect

  constructor(
    wallet: ObsidionWallet,
    sender: Account,
    tokenService: TokenService,
    contractService: ContractService,
    registryAddress?: AztecAddress,
    attestedLedger?: AttestedLedger,
  ) {
    super(wallet)
    this.sender = sender
    this.tokenService = tokenService
    this.contractService = contractService
    this.registryAddress = registryAddress
    this.storageClient = new PaylinkStorageClient()
    this.attestedLedger = attestedLedger
  }

  private requireAttestedLedger(): AttestedLedger {
    if (!this.attestedLedger) {
      throw new Error("AttestedLedger is required for paylink capsule operations")
    }
    return this.attestedLedger
  }

  /**
   * Build two capsules for a paylink transfer:
   * 1. A 1-field capsule at (paylinkContractAddress, methodSlot) → [noteRandomness]
   * 2. A signed 16-field token capsule at (tokenAddress, noteRandomness)
   *
   * For deposit: escrowAnchorHash = ZERO, amount from `depositAmount`.
   * For claim/refund: escrowAnchorHash + amount auto-resolved via resolveEscrowNote.
   */
  private async buildPaylinkTransferCapsules(
    paylinkContractAddress: AztecAddress,
    slotBigint: bigint,
    recipientAddress: AztecAddress,
    depositAmount?: bigint,
  ): Promise<{ capsules: Capsule[]; noteRandomness: Fr }> {
    const attestedLedger = this.requireAttestedLedger()
    const tokenAddress = this.tokenService.tokenAddress
    const noteRandomness = Fr.random()

    // 1-field capsule for the paylink contract: just [noteRandomness]
    const paylinkCapsule = new Capsule(paylinkContractAddress, new Fr(slotBigint), [noteRandomness])

    const isDeposit = slotBigint === DEPOSIT_CAPSULE_SLOT

    let amount: bigint
    let escrowAnchorHash: Fr | undefined

    if (isDeposit) {
      if (depositAmount === undefined) {
        throw new Error("depositAmount is required for deposit capsules")
      }
      amount = depositAmount
      escrowAnchorHash = Fr.ZERO
    } else {
      // Claim or refund: discover escrowAnchorHash + amount from the escrow's deposit note
      const escrowNote = await attestedLedger.resolveEscrowNote(paylinkContractAddress)
      amount = escrowNote.amount
      escrowAnchorHash = escrowNote.escrowAnchorHash
    }

    const result = await attestedLedger.buildPaylinkCapsuleData({
      recipientAddress,
      amount,
      escrowAnchorHash,
      noteRandomness,
      senderNoteRandomness: noteRandomness,
    })
    const tokenCapsule = new Capsule(tokenAddress, noteRandomness, result.capsuleData)

    return { capsules: [paylinkCapsule, tokenCapsule], noteRandomness }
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
  private getClaimService(paylinkType: ContractName): ClaimService {
    let service: ClaimService & ServiceBase
    switch (paylinkType) {
      case DEFAULT_CONTRACTS.paylinkEmail:
        if (!this.registryAddress) {
          throw new Error("Registry address is required for email paylinks")
        }
        service = new PaylinkEmailClaimService(
          this.wallet,
          this.sender,
          this.tokenService,
          this.registryAddress,
        )
        break

      case DEFAULT_CONTRACTS.paylinkZKPName:
        service = new PaylinkZKPNameClaimService(this.wallet, this.sender)
        break

      case DEFAULT_CONTRACTS.paylinkTwitter:
        service = new PaylinkTwitterClaimService(this.wallet, this.sender)
        break

      default:
        throw new Error(`Unsupported paylink type: ${paylinkType}`)
    }
    this._profileDelegate = service
    return service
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
    options?: MethodOptions,
  ): Promise<{
    txPromise: Promise<{ txHash: string; receipt: TxReceipt }>
    txHash: Promise<string>
  }> {
    const contractInstance = await this.reconstructPaylinkContractAndConsumeNote(
      paylinkType,
      claimParams.secret,
      claimParams.initHash,
      claimParams.ciphertext,
      new TxHash(Fr.fromString(claimParams.txHash)),
    )

    // Prepare the proof data using the processor
    const preparedProof = await this.prepareClaimInputs(paylinkType, proof)

    // Build claim capsules (one for paylink contract, one for token contract)
    const { capsules: claimCapsules } = await this.buildPaylinkTransferCapsules(
      contractInstance.address,
      CLAIM_CAPSULE_SLOT,
      this.sender.getAddress(), // claim goes to claimer
    )

    // Get the appropriate service and call claimPayment
    const service = this.getClaimService(paylinkType)

    const result = await service.claimPayment(contractInstance, preparedProof, this.sender, {
      ...options,
      capsules: claimCapsules,
    })

    return result
  }

  public async reconstructPaylinkContractAndConsumeNote(
    paylinkType: ContractName,
    secret: Fr,
    initHash: Fr,
    ciphertext: Fr[],
    txHash: TxHash,
  ): Promise<ContractBase> {
    const isUnifiedContract =
      paylinkType === DEFAULT_CONTRACTS.paylinkEmail ||
      paylinkType === DEFAULT_CONTRACTS.paylinkTwitter ||
      paylinkType === DEFAULT_CONTRACTS.paylinkZKPName
    const contractName = isUnifiedContract ? paylinkType : this.getContractNameForType(paylinkType)
    const artifact = await this.contractService.getArtifactForContract(contractName)

    // Register the contract to get its address (constant for all types)
    const contractAddress = await this.registerPaylinkContract(secret, initHash, artifact)

    // Create ContractBase instance for consuming the note
    const contractInstance = Contract.at(contractAddress, artifact, this.wallet)

    // Consume the note — required before claiming (OFFCHAIN delivery).
    if (ciphertext.length > 0) {
      await this.consumeNote(contractInstance, ciphertext, txHash)
    }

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
    ciphertext: Fr[],
    txHash: TxHash,
    gracePeriod: boolean,
    options?: MethodOptions,
  ) {
    const contractInstance = await this.reconstructPaylinkContractAndConsumeNote(
      paylinkType,
      secret,
      initHash,
      ciphertext,
      txHash,
    )

    // Build refund capsules (one for paylink contract, one for token contract)
    const { capsules: refundCapsules } = await this.buildPaylinkTransferCapsules(
      contractInstance.address,
      REFUND_CAPSULE_SLOT,
      this.sender.getAddress(), // refund goes back to depositor
    )

    const initFn = async () => {
      let interaction: ContractFunctionInteraction
      if (gracePeriod) {
        interaction = contractInstance.methods.refund_pre_claim!()
      } else {
        interaction = contractInstance.methods.refund_post_claim!()
      }

      return { interaction }
    }

    const sendOptions = await this.getSendOptions(this.sender.getAddress(), options)
    sendOptions.capsules = [...(sendOptions.capsules ?? []), ...refundCapsules]

    const buildResult = ({ txHash }: Record<string, unknown>) => ({ txHash: txHash as string })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions: {
        ...sendOptions,
        from: this.sender.getAddress(),
        additionalScopes: [contractInstance.address],
      },
      profile: options?.profile,
    })
  }

  // TODO: this is going to take alot of work to clean up and not just be happy path
  public async createPaylinkContract(
    args: PaylinkInitParams,
    paylinkType: ContractName,
    options?: MethodOptions,
  ) {
    // For unified contracts (paylinkEmail), use the type directly as the contract name
    // and specify the initializer method name (deposit instead of constructor)
    const isUnifiedContract =
      paylinkType === DEFAULT_CONTRACTS.paylinkEmail ||
      paylinkType === DEFAULT_CONTRACTS.paylinkTwitter ||
      paylinkType === DEFAULT_CONTRACTS.paylinkZKPName
    const escrowtype = isUnifiedContract ? paylinkType : this.getContractNameForType(paylinkType)
    const initializerName = isUnifiedContract ? "deposit" : undefined

    // Use the processor to get the correctly-ordered constructor args for this paylink type
    const constructorArgs = this.getConstructorArgs(paylinkType, args)

    // create the contract instance using the processor-derived constructor args
    const { instance, secret, artifact } = await this.getContractInstance(
      escrowtype,
      constructorArgs,
      initializerName,
    )

    // register the contract
    console.log(`[PaylinkService] Registering contract instance at ${instance.address.toString()}`)
    console.log(`[PaylinkService] Contract class ID: ${instance.currentContractClassId.toString()}`)
    console.log(`[PaylinkService] Sender address: ${this.sender.getAddress().toString()}`)
    await this.wallet.registerContract(instance, artifact, secret)
    console.log(`[PaylinkService] Contract registered successfully`)

    // Build capsules first so we know the noteRandomness for the authwit
    console.log(`[PaylinkService] Building deposit capsules...`)
    const { capsules: depositCapsules, noteRandomness } = await this.buildPaylinkTransferCapsules(
      instance.address,
      DEPOSIT_CAPSULE_SLOT,
      instance.address, // deposit goes to escrow contract
      args.amount,
    )
    console.log(`[PaylinkService] Deposit capsules built, noteRandomness: ${noteRandomness.toString()}`)

    // create the auth witness (must match the noteRandomness used in the actual transfer)
    console.log(`[PaylinkService] Constructing auth witness...`)
    const authwit = await this.tokenService.constructTransferCallAuthwit(
      args.amount,
      this.sender.getAddress(),
      instance.address,
      noteRandomness,
    )
    console.log(`[PaylinkService] Auth witness constructed`)

    const contract = Contract.at(instance.address, artifact, this.wallet)

    const interaction = isUnifiedContract
      ? contract.methods.deposit!(...constructorArgs)
      : contract.methods.constructor(...constructorArgs)
    console.log(`[PaylinkService] Interaction created (${isUnifiedContract ? 'deposit' : 'constructor'})`)

    const feePaymentMethod = options?.sendOptions?.fee?.paymentMethod

    if (options?.profile) {
      console.log(`[PaylinkService] Profiling interaction...`)
      await this.profileInteraction(
        interaction.with({ authWitnesses: [authwit], capsules: depositCapsules }),
        {
          from: this.sender.getAddress(),
          additionalScopes: [instance.address],
          ...(feePaymentMethod ? { fee: { paymentMethod: feePaymentMethod } } : {}),
        },
      )
      console.log(`[PaylinkService] Profiling complete`)
    }

    console.log(`[PaylinkService] Proving deposit transaction...`)
    const { provenTx, ciphertext } = await this.proveAndExtractCiphertext(
      interaction,
      authwit,
      depositCapsules,
      instance.address,
      feePaymentMethod,
    )
    console.log(`[PaylinkService] Deposit transaction proven successfully`)

    // send the transaction
    console.log(`[PaylinkService] Sending deposit transaction...`)
    const sentTx = provenTx.send()

    // TODO: will have to do the good ole promise chain here
    const tx = await sentTx
    console.log(`[PaylinkService] Deposit transaction sent`)

    const txHash = tx.txHash.toString()
    console.log(`[PaylinkService] Deposit txHash: ${txHash}`)

    // TODO: how much of this is dealt with on the frontend?
    // we can just return the paylink params
    const paylinkParams: PaylinkParams = {
      secret: secret,
      initHash: instance.initializationHash,
      txHash: txHash, // TODO: this is the txHash of the constructor transaction
      paylinkType: paylinkType,
      amount: args.amount,
      ciphertext: ciphertext,
    }

    return paylinkParams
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

    // Assert class ID matches expected value for supported paylink types
    const expectedClassId = EXPECTED_PAYLINK_CLASS_IDS[escrowtype]
    if (expectedClassId) {
      assert(
        instance.currentContractClassId.toString() === expectedClassId,
        `Unexpected class ID for ${escrowtype}: got ${instance.currentContractClassId.toString()}, expected ${expectedClassId}`,
      )
    }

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

  /**
   * Check if a paylink has been claimed by looking for its nullifier in the tree.
   *
   * The paylink contract's `_get_note` pushes a custom nullifier:
   *   Poseidon2::hash([contract_address, storage_slot], 2)
   * using noir stdlib's Poseidon2 (IV = message_size * 2^64).
   *
   * The kernel then siloes it: siloNullifier(contract_address, inner_nullifier).
   *
   * IMPORTANT: noir stdlib's Poseidon2::hash differs from aztec's poseidon2HashWithSeparator.
   * Must use @zkpassport/poseidon2 (matches noir stdlib) for the inner nullifier.
   *
   * The storage_slot for `paylink_email_note` (first field in Storage) is 1.
   */
  private static readonly PAYLINK_NOTE_STORAGE_SLOT = 1n

  public async isPaylinkClaimed(
    paylinkType: ContractName,
    initHash: Fr,
    contractSecret: Fr,
  ): Promise<boolean> {
    const contractAddress = await this.getContractAddress(paylinkType, initHash, contractSecret)

    // Replicate the contract's custom nullifier: Poseidon2::hash([contract_address, storage_slot], 2)
    // Uses @zkpassport/poseidon2 which matches noir stdlib's Poseidon2::hash
    const innerNullifier = new Fr(
      poseidon2Hash([contractAddress.toBigInt(), PaylinkService.PAYLINK_NOTE_STORAGE_SLOT]),
    )
    const siloedNullifier = await siloNullifier(contractAddress, innerNullifier)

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
    capsules?: Capsule[],
    contractAddress?: AztecAddress,
    feePaymentMethod?: FeePaymentMethod,
  ): Promise<{ provenTx: ProvenTx; ciphertext: Fr[] }> {
    console.log(`[PaylinkService] Building execution payload...`)
    const executionPayload = await interaction.request({
      authWitnesses: [authWitness],
      ...(capsules ? { capsules } : {}),
    })
    console.log(`[PaylinkService] Execution payload built`)

    // TODO: thought we made this part of the wallet?
    const gasSettings = GasSettings.default({
      maxFeesPerGas: await this.wallet.node.getCurrentMinFees(),
    })

    // If a feePaymentMethod is provided, merge its payload and use EXTERNAL
    let finalPayload = executionPayload
    let feePaymentMethodOptions = AccountFeePaymentMethodOptions.PREEXISTING_FEE_JUICE

    if (feePaymentMethod) {
      const feePayload = await feePaymentMethod.getExecutionPayload()
      finalPayload = mergeExecutionPayloads([feePayload, executionPayload])
      feePaymentMethodOptions = AccountFeePaymentMethodOptions.EXTERNAL
    }

    const chainInfo = await this.wallet.getChainInfo()
    console.log(`[PaylinkService] Creating tx execution request for sender: ${this.sender.getAddress().toString()}`)
    const txRequest = await this.sender.createTxExecutionRequest(
      finalPayload,
      gasSettings,
      chainInfo,
      {
        txNonce: Fr.random(),
        cancellable: false,
        feePaymentMethodOptions,
      },
    )
    console.log(`[PaylinkService] Tx execution request created, proving...`)

    const txProvingResult = await this.wallet.pxe.proveTx(txRequest, [this.sender.getAddress(), contractAddress!
    ])
    console.log(`[PaylinkService] Tx proven successfully`)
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
    }
  }

  /**
   * Register a paylink contract instance using initHash and classID.
   * This works for both deployed and non-deployed contracts.
   */
  private async registerPaylinkContract(
    secret: Fr,
    initHash: Fr,
    artifact: ContractArtifact,
  ): Promise<AztecAddress> {
    const publicKeys = (await deriveKeys(secret)).publicKeys
    const classID = (await getContractClassFromArtifact(artifact)).id

    const preInstance: ContractInstance = {
      currentContractClassId: classID,
      originalContractClassId: classID,
      initializationHash: initHash,
      publicKeys: publicKeys,
      salt: new Fr(0n),
      deployer: AztecAddress.ZERO,
      version: 1,
    }
    const address = await computeContractAddressFromInstance(preInstance)

    const instance = { ...preInstance, address }

    await this.wallet.registerContract(instance, artifact, secret)

    return instance.address
  }
}
