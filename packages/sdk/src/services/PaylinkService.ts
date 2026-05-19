// This is an MVP for a service that will be used for all the repeatable
// boilerplate code for all the different paylink types

import { Account } from "@aztec/aztec.js/account"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase, buildTeeOperation } from "./ServiceBase.js"
import { TokenService } from "./TokenService.js"
import { ContractArtifact, FieldLike } from "@aztec/aztec.js/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractService, DEFAULT_CONTRACTS, ContractName } from "@obsidion/contracts"
import { EXPECTED_PAYLINK_CLASS_IDS } from "@obsidion/core/constants"
import {
  CompleteAddress,
  computeContractAddressFromInstance,
  ContractInstance,
  ContractInstanceWithAddress,
  getContractClassFromArtifact,
  getContractInstanceFromInstantiationParams,
} from "@aztec/stdlib/contract"
import { Fr } from "@aztec/aztec.js/fields"
import { deriveKeys } from "@aztec/stdlib/keys"
import { TxReceipt } from "@aztec/aztec.js/tx"
import { Contract, ContractBase, ContractFunctionInteraction, NO_WAIT } from "@aztec/aztec.js/contracts"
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
import type {
  SpendMetadata,
  SpendMetadataResolver,
} from "@oxide/oxide-client/token_operations_collector.js"
import type { TeeSigner } from "@oxide/tee/types.js"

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
    teeSigner?: TeeSigner,
  ) {
    super(wallet, teeSigner)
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
    const { contract: contractInstance, instance } =
      await this.reconstructPaylinkContractAndConsumeNote(
        paylinkType,
        claimParams.secret,
        claimParams.initHash,
        claimParams.ciphertext,
        new TxHash(Fr.fromString(claimParams.txHash)),
      )

    // Pre-leaf cancel gate. Closes the seconds-long window between
    // `consumeNote` (node RPCs + PXE simulation) and leaf dispatch where
    // `withProvingScope` finally opens. An ids-first Back during this window
    // calls `useInFlowCancel.cancel()` → `'no-active-prove'`; without this
    // gate the hook silent-no-ops while the leaf continues and submits.
    // Throws the MARKED variant so the hook catch can distinguish
    // hook-owned terminalize from orchestrator-owned terminalize.
    if (options?.isCancelled?.()) {
      throw makePaylinkPreDispatchAbortError()
    }

    // Prepare the proof data using the processor
    const preparedProof = await this.prepareClaimInputs(paylinkType, proof)

    // Get the appropriate service and call claimPayment
    const service = this.getClaimService(paylinkType)

    // Resolve the per-claim TEE context once and thread it through. Leaves
    // do NOT construct any of these themselves — keeping resolver / signer
    // ownership in the router avoids per-flavor drift and lets test fixtures
    // stub the bag in one place. PaylinkService holds its own TeeSigner
    // directly (lifted to ServiceBase) — no broker through TokenService.
    const teeSigner = this.getTeeSigner()
    const tokenContract = await this.tokenService.getTokenContract()
    const resolveSpendMetadata = await this.makePaylinkSpendMetadataResolver(
      claimParams.secret,
      contractInstance.address,
      instance,
    )

    const result = await service.claimPayment(contractInstance, preparedProof, this.sender, {
      ...options,
      teeSigner,
      resolveSpendMetadata,
      tokenContract,
      amount: claimParams.amount,
    })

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

    // Register the contract (constant for all types) — keep the instance so the
    // caller can derive `CompleteAddress` for the paylink spend-metadata resolver.
    const instance = await this.registerPaylinkContract(secret, initHash, artifact)

    // Create ContractBase instance for consuming the note
    const contract = Contract.at(instance.address, artifact, this.wallet)

    // Consume the note — required before claiming (OFFCHAIN delivery).
    if (ciphertext.length > 0) {
      await this.consumeNote(contract, ciphertext, txHash)
    }

    return { contract, instance }
  }

  /**
   * Build a {@link SpendMetadataResolver} bound to a specific paylink contract.
   *
   * Mirrors {@link ObsidionAccountContractManager.makeSpendMetadataResolver} but
   * derives the owner `CompleteAddress` from the paylink contract `instance`
   * (built in `registerPaylinkContract` via `computeContractAddressFromInstance`)
   * rather than from a `SchnorrAccountContract` artifact. Uses oxide's
   * `CompleteAddress.fromSecretKeyAndInstance` so partial-address derivation
   * stays internal to stdlib (see `oxide-client/src/spend_metadata.ts:36`).
   *
   * The closure asserts the nullified note's `owner` matches the paylink address
   * — guards against mis-wired notes leaking into a paylink resolver.
   */
  public async makePaylinkSpendMetadataResolver(
    paylinkSecret: Fr,
    paylinkAddress: AztecAddress,
    instance: ContractInstanceWithAddress,
  ): Promise<SpendMetadataResolver> {
    const keys = await deriveKeys(paylinkSecret)
    const completeAddress = await CompleteAddress.fromSecretKeyAndInstance(
      paylinkSecret,
      instance,
    )
    return async (nullified): Promise<SpendMetadata> => {
      if (!nullified.owner.equals(paylinkAddress)) {
        throw new Error(
          `[PaylinkService.makePaylinkSpendMetadataResolver] Owner mismatch: nullified note owner ${nullified.owner} != paylink address ${paylinkAddress}`,
        )
      }
      return {
        creationTxHash: nullified.creationTxHash,
        ownerAddressPreimage: completeAddress,
        masterNullifierSecretKey: keys.masterNullifierHidingKey,
      }
    }
  }

  /**
   * Refund a paylink during the grace period, before the claim window opens (now < from_claimable)
   * Routes to the appropriate leaf service based on paylink type.
   *
   * `amount` is the depositor-supplied amount from the share-link
   * `PaylinkParams` and is used both for the asserted-token
   * `transfer_private_to_private(paylink, depositor, amount)` operation
   * built by {@link buildTeeOperation} and for the post-sim cross-check
   * against the destination note minted by the refund. The caller is
   * responsible for sourcing it from the original `PaylinkParams.amount`.
   */
  public async refundPaylink(
    paylinkType: ContractName,
    secret: Fr,
    initHash: Fr,
    ciphertext: Fr[],
    txHash: TxHash,
    gracePeriod: boolean,
    amount: bigint,
    options?: MethodOptions,
  ) {
    const { contract: contractInstance, instance } =
      await this.reconstructPaylinkContractAndConsumeNote(
        paylinkType,
        secret,
        initHash,
        ciphertext,
        txHash,
      )

    // Pre-leaf cancel gate. PaylinkService is both router AND leaf for
    // refund (no per-flavor service). Same gate semantics as `claimPaylink`:
    // throw the MARKED AbortError so the hook catch routes the
    // terminalize through the hook-owned path.
    if (options?.isCancelled?.()) {
      throw makePaylinkPreDispatchAbortError()
    }

    const teeSigner = this.getTeeSigner()
    const tokenContract = await this.tokenService.getTokenContract()
    const resolveSpendMetadata = await this.makePaylinkSpendMetadataResolver(
      secret,
      contractInstance.address,
      instance,
    )
    const paymentMethod = options?.sendOptions?.fee?.paymentMethod as
      | SponsoredFeePaymentMethod
      | undefined

    const initFn = async () => {
      const result = await buildTeeOperation(
        {
          wallet: this.wallet,
          node: this.wallet.node,
          paymentMethod,
        },
        // batchSender = depositor — the tx originator. The TEE assertion is
        // relaxed (see ServiceBase.buildTeeOperation comment 2) so we can
        // pass `op.from = paylink.address` while routing the batch through
        // the depositor's entrypoint.
        this.sender.getAddress(),
        {
          tokenContract,
          signer: teeSigner,
          operations: [
            {
              kind: "transfer",
              from: contractInstance.address,
              to: this.sender.getAddress(),
              amount,
            },
          ],
          buildOperationCall: (_op, capsules) => {
            const method = gracePeriod
              ? contractInstance.methods.refund_pre_claim!()
              : contractInstance.methods.refund_post_claim!()
            return method.with({ capsules })
          },
          resolveSpendMetadata,
          additionalScopes: [contractInstance.address],
        },
      )

      // Post-sim share-link tampering guard. Refund mints a destination note
      // owned by the depositor; pick by owner to skip the paylink-owned
      // change note (the leftover state-of-paylink note when the deposit
      // had surplus over what's being refunded).
      const destNote = result.tokenOperation.createdNotes.find((n) =>
        n.owner.equals(this.sender.getAddress()),
      )
      if (!destNote || destNote.amount.toBigInt() !== amount) {
        throw new Error(
          `[PaylinkService.refundPaylink] Share-link amount mismatch: link says ${amount}, collected destination note ${destNote?.amount.toBigInt() ?? "missing"}`,
        )
      }

      return { interaction: result.batchCall, sendOpts: result.sendOpts }
    }

    const sendOptionsBase = await this.getSendOptions(this.sender.getAddress(), options)

    // Merge caller-supplied operationId / kind onto sendOptions so they reach
    // `wallet.sendTx` via `BatchCall.send` (mirrors TokenBridgeService's
    // pattern). Refund DOES forward `kind` — PaylinkService acts as both
    // router and leaf for refund.
    const sendOptions =
      options?.operationId !== undefined || options?.kind !== undefined
        ? {
            ...sendOptionsBase,
            ...(options?.operationId !== undefined ? { operationId: options.operationId } : {}),
            ...(options?.kind !== undefined ? { kind: options.kind } : {}),
          }
        : sendOptionsBase

    const buildResult = ({ txHash }: Record<string, unknown>) => ({ txHash: txHash as string })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions: {
        ...sendOptions,
        from: this.sender.getAddress(),
        additionalScopes: [contractInstance.address],
      },
      profile: options?.profile,
      operationId: options?.operationId,
      kind: options?.kind,
    })
  }

  // TODO: this is going to take alot of work to clean up and not just be happy path
  public async createPaylinkContract(
    args: PaylinkInitParams,
    paylinkType: ContractName,
    options?: MethodOptions<{ resolveSpendMetadata?: SpendMetadataResolver }>,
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

    // create the auth witness for the token transfer inside deposit. Paylink's
    // `deposit` initializer calls `AssertedToken::transfer_private_to_private(
    // sender, paylink, amount)`. Inside the token, `_validate_from_private`
    // sees `from = sender ≠ msg_sender = paylink`, so it falls through to the
    // authwit branch — this witness is what satisfies it.
    const authwit = await this.tokenService.constructTransferCallAuthwit(
      args.amount,
      this.sender.getAddress(),
      instance.address,
    )

    const contract = Contract.at(instance.address, artifact, this.wallet)

    // Resolve fee payment method: use explicit option, or fall back to wallet's default.
    // Same cast pattern as TokenService — `buildTeeOperation` narrows to
    // `SponsoredFeePaymentMethod | undefined`; runtime accepts any
    // `FeePaymentMethod` since the helper only forwards it to
    // `simulateTx`/`batchCall.request` which type-check against the parent
    // interface.
    let feePaymentMethod = options?.sendOptions?.fee?.paymentMethod as
      | SponsoredFeePaymentMethod
      | undefined
    if (!feePaymentMethod) {
      const defaultOpts = await this.wallet.getDefaultSendOptions(this.sender.getAddress())
      feePaymentMethod = defaultOpts?.fee?.paymentMethod as SponsoredFeePaymentMethod | undefined
    }

    // Paylink deposit nullifies sender notes via the inner
    // `transfer_private_to_private(sender, paylink, amount)` call inside the
    // asserted token. Route the whole batch through `buildTeeOperation` so the
    // seed / TEE notes / TEE metadata / strict-mode capsules are populated for
    // the inner call — without this, the token contract's
    // `capsules::load(...).unwrap()` reverts on `AssertedNote::create`.
    const resolveSpendMetadata = options?.resolveSpendMetadata
    if (!resolveSpendMetadata) {
      throw new Error(
        "[PaylinkService.createPaylinkContract] `resolveSpendMetadata` is required: deposit nullifies sender notes via the inner `transfer_private_to_private` call, and the TEE dispatch helper needs a resolver to hydrate them for signing. Pass `accountManager.makeSpendMetadataResolver()` (ObsidionAccount) or `buildSpendMetadata`-backed resolver (Schnorr fixtures).",
      )
    }
    const teeSigner = this.getTeeSigner()
    const tokenContract = await this.tokenService.getTokenContract()

    const { batchCall, sendOpts } = await buildTeeOperation(
      { wallet: this.wallet, node: this.wallet.node, paymentMethod: feePaymentMethod },
      this.sender.getAddress(),
      {
        tokenContract,
        signer: teeSigner,
        operations: [
          {
            kind: "transfer",
            from: this.sender.getAddress(),
            to: instance.address,
            amount: args.amount,
          },
        ],
        buildOperationCall: (_op, capsules) =>
          (isUnifiedContract
            ? contract.methods.deposit!(...constructorArgs)
            : contract.methods.constructor(...constructorArgs)
          ).with({ authWitnesses: [authwit], capsules }),
        resolveSpendMetadata,
        additionalScopes: [instance.address],
      },
    )

    // Pre-dispatch cancel gate (immediate-cancel-dismiss plan, 2026-05-12).
    // Closes the post-prep / pre-`withProvingScope` window. Mirrors the gate
    // in `PaylinkService.claimPaylink` / `refundPaylink` and in
    // `TokenService.sendToken` / `exitToL1Private`. Caller
    // (`usePaylink.createDirectPaylink` / `usePaylinkEmail.createEmailPaylink`)
    // discriminates the resulting AbortError via
    // `isPaylinkPreDispatchAbortError` and owns the synth-row terminalize.
    if (options?.isCancelled?.()) {
      throw makePaylinkPreDispatchAbortError()
    }

    // Convert the TEE-signed BatchCall into an ExecutionPayload so we can use
    // `wallet.sendTx`'s `onProven` hook — needed for the synchronous
    // ciphertext extraction below. `batchCall.request({ fee })` merges the FPC
    // fee setup call into the payload exactly as the legacy single-interaction
    // request did (verified at `aztec.js/src/contract/batch_call.ts:31-40`).
    const executionPayload = await batchCall.request({ fee: sendOpts.fee })

    let extractedCiphertext: Fr[] | undefined
    const sendResult = await this.wallet.sendTx(executionPayload, {
      from: this.sender.getAddress(),
      additionalScopes: [instance.address],
      operationId: options?.operationId,
      kind: "paylink-create",
      wait: NO_WAIT,
      onProven: (provenTx) => {
        // Synchronous read of the proven tx's offchain effects. A throw
        // here aborts the rest of the wallet pipeline (no submit, no
        // persist) — desired behavior, since a paylink without a valid
        // ciphertext URL would be unrecoverable for the user (funds
        // escrowed but link unsharable).
        const offchain = provenTx.offchainEffects[0]
        if (!offchain) {
          throw new Error(
            "PaylinkService.createPaylinkContract: paylink-deposit tx produced no offchain effects",
          )
        }
        extractedCiphertext = offchain.data.slice(2, PRIVATE_LOG_CIPHERTEXT_LEN)
      },
    })

    if (extractedCiphertext === undefined) {
      // Defensive: onProven didn't fire (would only happen if the wallet
      // skipped the callback site entirely, e.g. via the parked-fast-path
      // before onProven is wired into that branch). Surface as a hard
      // error so the paylink isn't silently broken.
      throw new Error(
        "PaylinkService.createPaylinkContract: ciphertext was not extracted from the proven tx",
      )
    }

    const txHash = sendResult.txHash.toString()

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

    const instance: ContractInstanceWithAddress = { ...preInstance, address }

    await this.wallet.registerContract(instance, artifact, secret)

    return instance
  }
}
