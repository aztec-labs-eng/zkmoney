// This is an MVP for a service that will be used for all the repeatable
// boilerplate code for all the different paylink types

import { Account } from "@aztec/aztec.js/account"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase } from "./ServiceBase.js"
import { TokenService } from "./TokenService.js"
import { ContractArtifact, FieldLike } from "@aztec/aztec.js/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractService, DEFAULT_CONTRACTS, ContractName } from "@obsidion/contracts"
import { EXPECTED_PAYLINK_CLASS_IDS } from "@obsidion/core/constants"
import {
  computeContractAddressFromInstance,
  getContractClassFromArtifact,
  getContractInstanceFromInstantiationParams,
  type ContractInstance,
  type ContractInstanceWithAddress,
} from "@aztec/stdlib/contract"
import { Fr } from "@aztec/aztec.js/fields"
import { deriveKeys } from "@aztec/stdlib/keys"
import { TxReceipt } from "@aztec/aztec.js/tx"
import {
  Contract,
  ContractBase,
  ContractFunctionInteraction,
  NO_WAIT,
} from "@aztec/aztec.js/contracts"
import { AuthWitness } from "@aztec/aztec.js/authorization"
import { GasSettings } from "@aztec/stdlib/gas"
import { AccountFeePaymentMethodOptions } from "@aztec/entrypoints/account"
import { ProvenTx } from "../obsidion/ProvenTx.js"
import { proveTxWithProgress } from "../obsidion/proving-progress-helpers.js"
import { PRIVATE_LOG_CIPHERTEXT_LEN } from "@aztec/constants"
import { TxEffect, TxHash, mergeExecutionPayloads } from "@aztec/stdlib/tx"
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

import { hashAndTruncate } from "../utils/helper.js"
import { Capsule } from "@aztec/stdlib/tx"
import { FeePaymentMethod, SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import {
  PaylinkDirectClaimService,
  PaylinkEmailClaimService,
  PaylinkTwitterClaimService,
  PaylinkZKPNameClaimService,
} from "./index.js"
import { makePaylinkPreDispatchAbortError } from "../obsidion/cancel/abort.js"
import { submit } from "@oxide/oxide-client/l2_operations.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { makePaylinkSpendMetadataResolver } from "./paylink/paylinkSpendMetadata.js"

const DOMAIN = "https://claim.zk.money"

/** Convert standard base64 to base64url (RN Buffer polyfill doesn't support "base64url" encoding) */
function toBase64Url(b64: string): string {
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

/** Convert base64url back to standard base64 (also accepts standard base64 as-is) */
function fromBase64Url(b64url: string): string {
  let s = b64url.replace(/-/g, "+").replace(/_/g, "/")
  while (s.length % 4) s += "="
  return s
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
  commitment?: FieldLike
}

export class PaylinkService extends ServiceBase {
  private sender: Account
  private tokenService: TokenService
  private contractService: ContractService // could also just get it from the singleton
  private storageClient: PaylinkStorageClient
  private registryAddress?: AztecAddress // For email and identity verification
  public txEffect?: TxEffect

  constructor(
    wallet: ObsidionWallet,
    sender: Account,
    tokenService: TokenService,
    contractService: ContractService,
    registryAddress?: AztecAddress,
    paylinkStorageUrl?: string,
  ) {
    super(wallet)
    this.sender = sender
    this.tokenService = tokenService
    this.contractService = contractService
    this.registryAddress = registryAddress
    this.storageClient = new PaylinkStorageClient(paylinkStorageUrl)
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
        service = new PaylinkEmailClaimService(this.wallet, this.sender)
        break

      case DEFAULT_CONTRACTS.paylinkZKPName:
        service = new PaylinkZKPNameClaimService(this.wallet, this.sender)
        break

      case DEFAULT_CONTRACTS.paylinkTwitter:
        service = new PaylinkTwitterClaimService(this.wallet, this.sender)
        break

      case DEFAULT_CONTRACTS.paylinkDirect:
        service = new PaylinkDirectClaimService(this.wallet, this.sender)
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
    const depositTxHash = new TxHash(Fr.fromString(claimParams.txHash))
    const { contract: contractInstance, instance: paylinkInstance } =
      await this.reconstructPaylinkContractAndConsumeNote(
        paylinkType,
        claimParams.secret,
        claimParams.initHash,
        claimParams.ciphertext,
        depositTxHash,
      )

    // Pre-leaf cancel gate. Closes the seconds-long window between
    // `consumeNote` (node RPCs + PXE simulation) and leaf dispatch.
    // The IN-FLIGHT cancellation (post-prove) seam is gone — oxide's
    // `submit()` bypasses `wallet.sendTx`; same gap as `TokenService.sendToken`
    // / `createPaylinkContract` / `refundPaylink`.
    if (options?.isCancelled?.()) {
      throw makePaylinkPreDispatchAbortError()
    }

    // Prepare the proof data using the processor
    const preparedProof = await this.prepareClaimInputs(paylinkType, proof)

    // Get the appropriate service and call claimPayment
    const service = this.getClaimService(paylinkType)

    const result = await service.claimPayment(
      contractInstance,
      preparedProof,
      this.sender,
      {
        tokenService: this.tokenService,
        paylinkSecret: claimParams.secret,
        paylinkInstance,
        depositTxHash,
      },
      options,
    )

    return result
  }

  public async reconstructPaylinkContractAndConsumeNote(
    paylinkType: ContractName,
    secret: Fr,
    initHash: Fr,
    ciphertext: Fr[],
    txHash: TxHash,
  ): Promise<{ contract: ContractBase; instance: ContractInstanceWithAddress }> {
    const isUnifiedContract =
      paylinkType === DEFAULT_CONTRACTS.paylinkEmail ||
      paylinkType === DEFAULT_CONTRACTS.paylinkTwitter ||
      paylinkType === DEFAULT_CONTRACTS.paylinkZKPName ||
      paylinkType === DEFAULT_CONTRACTS.paylinkDirect
    const contractName = isUnifiedContract ? paylinkType : this.getContractNameForType(paylinkType)
    const artifact = await this.contractService.getArtifactForContract(contractName)

    // Register the contract to get its address (constant for all types)
    const paylinkInstance = await this.registerPaylinkContract(secret, initHash, artifact)

    // Create ContractBase instance for consuming the note
    const contractInstance = Contract.at(paylinkInstance.address, artifact, this.wallet)

    // Consume the note — required before claiming (OFFCHAIN delivery).
    if (ciphertext.length > 0) {
      await this.consumeNote(contractInstance, ciphertext, txHash)
    }

    return { contract: contractInstance, instance: paylinkInstance }
  }

  /**
   * Refund a paylink during the grace period (before the claim window opens, `now < from_claimable`)
   * OR after the claim window closes (`now > until_claimable`), depending on `gracePeriod`.
   *
   * Routes through oxide's `submit()` outer-call kind so the inner
   * `transfer_private_to_private(paylink_contract -> sender, amount)` triggered
   * by the noir `execute_refund` flow ships with the TEE capsules / publish_da
   * required for the resulting note to validate on the sender's PXE.
   *
   * The nullified note belongs to the paylink contract; the spend metadata
   * resolver is derived from the paylink `secret` via {@link makePaylinkSpendMetadataResolver}.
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
    const { contract: contractInstance, instance: paylinkInstance } =
      await this.reconstructPaylinkContractAndConsumeNote(
        paylinkType,
        secret,
        initHash,
        ciphertext,
        txHash,
      )

    // Pre-leaf cancel gate. Same gate semantics as `claimPaylink`: throw the
    // MARKED AbortError so the hook catch routes the terminalize through the
    // hook-owned path. The IN-FLIGHT cancellation (post-prove) hook is no
    // longer available — oxide's `submit()` bypasses `wallet.sendTx`; same
    // gap as `TokenService.sendToken` / `createPaylinkContract`.
    if (options?.isCancelled?.()) {
      throw makePaylinkPreDispatchAbortError()
    }

    const interaction: ContractFunctionInteraction = gracePeriod
      ? contractInstance.methods.refund_pre_claim!()
      : contractInstance.methods.refund_post_claim!()

    // Resolve fee payment method.
    let feePaymentMethod = options?.sendOptions?.fee?.paymentMethod
    if (!feePaymentMethod) {
      const defaultOpts = await this.wallet.getDefaultSendOptions(this.sender.getAddress())
      feePaymentMethod = defaultOpts?.fee?.paymentMethod
    }

    const resolveSpendMetadata = makePaylinkSpendMetadataResolver(secret, paylinkInstance, txHash)

    const tokenContract = await this.tokenService.getTokenContract()
    const teeSigner = this.tokenService.getTokenTeeSigner()

    const { receipt } = await submit(
      {
        wallet: this.wallet,
        node: this.wallet.node,
        paymentMethod: feePaymentMethod as SponsoredFeePaymentMethod | undefined,
      },
      this.sender.getAddress(),
      {
        contract: tokenContract,
        signer: teeSigner,
        operations: [
          {
            kind: "outerCall",
            interaction,
            // Paylink contract owns the nullified note + is the caller of the
            // inner transfer — PXE needs its keys in scope.
            additionalScopes: [paylinkInstance.address],
          },
        ],
        resolveSpendMetadata,
      },
    )

    const resolvedTxHash = receipt.txHash.toString()
    return {
      txHash: Promise.resolve(resolvedTxHash),
      txPromise: Promise.resolve({ txHash: resolvedTxHash, receipt }),
    }
  }

  /**
   * Build, fund, and submit a paylink-escrow deposit through oxide's `submit()`
   * pipeline so the AssertedToken transfer the deposit triggers internally
   * carries the TEE-signed capsules needed for `validate_note` to accept the
   * paylink-owned balance note PXE-side.
   *
   * Cancel pipeline gap (parity with `TokenService.sendToken` /
   * `TokenBridgeService.exitToL1Private`): routing through `submit()` bypasses
   * `wallet.sendTx`, so the legacy `onProven` / `kind: "paylink-create"`
   * cancel/proving-progress hooks no longer fire. The pre-dispatch gate
   * below still honours an immediate-cancel tap.
   */
  public async createPaylinkContract(
    args: PaylinkInitParams,
    paylinkType: ContractName,
    options?: MethodOptions<{
      /** Sender-side spend metadata resolver. Required: the deposit transfer
       *  nullifies the sender's existing balance notes, and oxide's TEE needs
       *  this resolver to hydrate them for signing. Pass
       *  `accountManager.makeSpendMetadataResolver()` (ObsidionAccount) or a
       *  `buildSpendMetadata`-backed resolver (Schnorr fixtures). */
      resolveSpendMetadata?: SpendMetadataResolver
    }>,
  ) {
    // For unified contracts (paylinkEmail), use the type directly as the contract name
    // and specify the initializer method name (deposit instead of constructor)
    const isUnifiedContract =
      paylinkType === DEFAULT_CONTRACTS.paylinkEmail ||
      paylinkType === DEFAULT_CONTRACTS.paylinkTwitter ||
      paylinkType === DEFAULT_CONTRACTS.paylinkZKPName ||
      paylinkType === DEFAULT_CONTRACTS.paylinkDirect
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
    await this.wallet.registerContract(instance, artifact, secret)

    // create the auth witness for the inner `transfer_private_to_private` that
    // `paylink.deposit` performs on the AssertedToken. AssertedToken's
    // `_validate_from_private` falls back to `assert_current_call_valid_authwit`
    // when `from != msg_sender`, so this authwit is what authorises the paylink
    // contract to spend the sender's balance.
    const authwit = await this.tokenService.constructTransferCallAuthwit(
      args.amount,
      this.sender.getAddress(),
      instance.address,
    )

    console.log("authwit", authwit)

    const contract = Contract.at(instance.address, artifact, this.wallet)

    const interaction = isUnifiedContract
      ? contract.methods.deposit!(...constructorArgs)
      : contract.methods.constructor(...constructorArgs)

    // Resolve fee payment method: use explicit option, or fall back to wallet's default
    let feePaymentMethod = options?.sendOptions?.fee?.paymentMethod
    if (!feePaymentMethod) {
      const defaultOpts = await this.wallet.getDefaultSendOptions(this.sender.getAddress())
      feePaymentMethod = defaultOpts?.fee?.paymentMethod
    }

    if (options?.profile) {
      await this.profileInteraction(interaction.with({ authWitnesses: [authwit] }), {
        from: this.sender.getAddress(),
        additionalScopes: [instance.address],
        ...(feePaymentMethod ? { fee: { paymentMethod: feePaymentMethod } } : {}),
      })
    }

    // Pre-dispatch cancel gate (immediate-cancel-dismiss plan, 2026-05-12).
    // Still fires before any tx leaves the SDK — preserved across the
    // sendTx → submit() migration. The post-prove cancel seam that
    // `wallet.sendTx`'s `onProven` provided is gone (oxide pipeline does its
    // own BatchCall.send); same gap as `TokenService.sendToken`.
    if (options?.isCancelled?.()) {
      throw makePaylinkPreDispatchAbortError()
    }

    const resolveSpendMetadata = options?.resolveSpendMetadata
    if (!resolveSpendMetadata) {
      throw new Error(
        "[PaylinkService.createPaylinkContract] `resolveSpendMetadata` is required: the deposit transfer nullifies the sender's notes, and oxide's submit() needs a resolver to hydrate them for TEE signing. Pass `accountManager.makeSpendMetadataResolver()` (ObsidionAccount) or `buildSpendMetadata`-backed resolver (Schnorr fixtures).",
      )
    }

    const tokenContract = await this.tokenService.getTokenContract()
    const teeSigner = this.tokenService.getTokenTeeSigner()

    console.log("teeSigner", teeSigner)

    const { receipt, offchainMessages } = await submit(
      {
        wallet: this.wallet,
        node: this.wallet.node,
        paymentMethod: feePaymentMethod as SponsoredFeePaymentMethod | undefined,
      },
      this.sender.getAddress(),
      {
        contract: tokenContract,
        signer: teeSigner,
        operations: [
          {
            kind: "outerCall",
            interaction,
            authwits: [authwit],
            // Paylink contract owns the inserted note + emits an OFFCHAIN
            // self-delivery — PXE needs the contract's keys in scope.
            additionalScopes: [instance.address],
          },
        ],
        resolveSpendMetadata,
      },
    )

    // The paylink contract delivers its own note to itself via
    // `MessageDelivery.OFFCHAIN` (see `paylink_*/main.nr::deposit`). Pick the
    // matching message out of `BatchCall.send`'s parsed offchainMessages
    // (`extractOffchainOutput` already split `OFFCHAIN_MESSAGE_IDENTIFIER`-tagged
    // effects off `offchainEffects`).
    const paylinkMessage = offchainMessages.find(
      (m) => m.contractAddress.equals(instance.address) && m.recipient.equals(instance.address),
    )
    if (!paylinkMessage) {
      throw new Error(
        "PaylinkService.createPaylinkContract: paylink-deposit tx produced no offchain message for the paylink contract — the deposit-side delivery either failed or didn't reach the offchainMessages stream.",
      )
    }
    const extractedCiphertext = paylinkMessage.payload

    const txHash = receipt.txHash.toString()

    const paylinkParams: PaylinkParams = {
      secret: secret,
      initHash: instance.initializationHash,
      txHash: txHash,
      paylinkType: paylinkType,
      amount: args.amount,
      ciphertext: extractedCiphertext,
      commitment: args.hash,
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
    return (await this.getPaylinkInstanceFromParams(paylinkType, contractSecret, initHash)).address
  }

  private async getPaylinkInstanceFromParams(
    paylinkType: ContractName,
    secret: Fr,
    initHash: Fr,
  ): Promise<ContractInstanceWithAddress> {
    const isUnifiedContract =
      paylinkType === DEFAULT_CONTRACTS.paylinkEmail ||
      paylinkType === DEFAULT_CONTRACTS.paylinkTwitter ||
      paylinkType === DEFAULT_CONTRACTS.paylinkZKPName ||
      paylinkType === DEFAULT_CONTRACTS.paylinkDirect
    const contractName = isUnifiedContract ? paylinkType : this.getContractNameForType(paylinkType)
    const artifact = await this.contractService.getArtifactForContract(contractName)

    return this.buildPaylinkContractInstance(secret, initHash, artifact)
  }

  /**
   * Compute the OAuth nonce for a paylink claim.
   * This nonce is passed to the identity provider (Google/Apple) during sign-in
   * and must match what the Noir contract verifies.
   *
   * @param noncePreimage - Random bigint generated by the claimer
   * @param address - Claimer's Aztec address as bigint
   * @returns Decimal string of poseidon2Hash([noncePreimage, address])
   */
  public static computeNonce(noncePreimage: bigint, address: bigint): string {
    return poseidon2Hash([noncePreimage, address]).toString(10)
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

    // anchor_block_timestamp is the timestamp of the block the tx landed in —
    // used by offchain.nr::sync_inbox for message TTL (MAX_MSG_TTL = MAX_TX_LIFETIME + 2h).
    const blockHeader = await this.wallet.node.getBlockHeader(indexTxEffect.l2BlockNumber)
    assert(blockHeader, `No block header at ${indexTxEffect.l2BlockNumber}`)
    const anchorBlockTimestamp = blockHeader.globalVariables.timestamp

    // Paylink notes are always delivered to the escrow contract itself; the
    // escrow is both the "recipient" for offchain-message scoping AND the
    // msg.sender for the offchain_receive call.
    const recipient = escrowContract.address

    assert(escrowContract.methods.offchain_receive, "Contract has no offchain_receive")
    await escrowContract.methods.offchain_receive!([
      {
        ciphertext,
        recipient,
        // eslint-disable-next-line camelcase
        tx_hash: txHash.hash,
        // eslint-disable-next-line camelcase
        anchor_block_timestamp: anchorBlockTimestamp,
      },
    ]).simulate({ from: recipient })
  }

  public async proveAndExtractCiphertext(
    interaction: ContractFunctionInteraction,
    authWitness: AuthWitness,
    capsules?: Capsule[],
    contractAddress?: AztecAddress,
    feePaymentMethod?: FeePaymentMethod,
  ): Promise<{ provenTx: ProvenTx; ciphertext: Fr[] }> {
    const executionPayload = await interaction.request({
      authWitnesses: [authWitness],
      ...(capsules ? { capsules } : {}),
    })

    // TODO: thought we made this part of the wallet?
    const gasSettings = GasSettings.fallback({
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

    const txProvingResult = await proveTxWithProgress(this.wallet.pxe, txRequest, {
      scopes: [this.sender.getAddress(), contractAddress!],
      senderForTags: this.sender.getAddress(),
    })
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

    // Encode hash and AES key for URL using base64url (no +, /, or padding =)
    // Manual conversion because RN Buffer polyfill doesn't support "base64url" encoding
    const hashEncoded = toBase64Url(Buffer.from(hash, "hex").toString("base64"))
    const keyEncoded = toBase64Url(aesKey.toString("base64"))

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
    console.log("[parsePaylinkUrl] input url:", url)

    // Parse URL to extract hash and AES key
    const urlObj = new URL(url)
    const pathParts = urlObj.pathname.split("/")
    const hashEncoded = pathParts[pathParts.length - 1]
    const keyEncoded = urlObj.hash.substring(1) // Remove '#' prefix

    if (!hashEncoded || !keyEncoded) {
      throw new Error("Invalid paylink URL format")
    }

    // Decode hash and AES key (support both base64url and standard base64 for backwards compat)
    const hashBuffer = Buffer.from(fromBase64Url(hashEncoded), "base64")
    const hash = hashBuffer.toString("hex")
    const aesKey = Buffer.from(fromBase64Url(keyEncoded), "base64")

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
        commitmentHash: data.commitment?.toString(),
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
    // Wrap with Buffer.from() — Hermes subarray returns Uint8Array which bb-rn.js rejects
    const iv = Buffer.from(encryptedData.subarray(0, 16))
    const ciphertext = Buffer.from(encryptedData.subarray(16))

    const decrypted = await aes.decryptBufferCBC(ciphertext, iv, aesKey)

    const decryptedStr = Buffer.from(decrypted).toString("utf8")
    // AES-CBC decryption may include PKCS7 padding bytes — strip them
    const lastByte = decrypted[decrypted.length - 1]
    console.log("[decryptPaylinkData] last byte (potential padding):", lastByte)

    const data = JSON.parse(decryptedStr)

    return {
      secret: Fr.fromString(data.secret),
      initHash: Fr.fromString(data.initHash),
      txHash: data.txHash,
      paylinkType: data.paylinkType,
      amount: BigInt(data.amount),
      ciphertext: data.ciphertext
        ? data.ciphertext.map((frStr: string) => Fr.fromString(frStr))
        : [],
      commitment: data.commitmentHash ? Fr.fromString(data.commitmentHash) : undefined,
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
  ): Promise<ContractInstanceWithAddress> {
    const instance = await this.buildPaylinkContractInstance(secret, initHash, artifact)

    await this.wallet.registerContract(instance, artifact, secret)

    return instance
  }

  private async buildPaylinkContractInstance(
    secret: Fr,
    initHash: Fr,
    artifact: ContractArtifact,
  ): Promise<ContractInstanceWithAddress> {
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
    return { ...preInstance, address }
  }
}
