// This is an MVP for a service that will be used for all the repeatable
// boilerplate code for all the different paylink types

import { Account, NO_FROM } from "@aztec/aztec.js/account"
import { computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { ObsidionAccount } from "../obsidion/alpha/account/ObsidionAccount.js"
import { buildSponsoredTeeOperation } from "./sponsoredTeeOperation.js"
import {
  buildAccountBatchCall,
  chainInfoFields,
  contractClassWitness,
  registerSponsorFpc,
  type ClaimSponsorContext,
} from "./claimSponsor.js"
import { buildOperationCall } from "./paylink/paylinkClaimSubmit.js"
import { makePaylinkSpendMetadataResolver } from "./paylink/paylinkSpendMetadata.js"
import { computeIntentsOnlySignatureHash } from "../feePaymentMethod/sponsoredCall.js"
import { MethodOptions, ServiceBase } from "./ServiceBase.js"
import { prepareDepositSubmit } from "./paylink/paylinkDepositSubmit.js"
import { TokenService } from "./TokenService.js"
import { ContractArtifact, FieldLike } from "@aztec/aztec.js/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractService, DEFAULT_CONTRACTS, ContractName } from "@obsidion/contracts"
import { EXPECTED_PAYLINK_CLASS_IDS } from "@obsidion/core/constants"
import {
  computeContractAddressFromInstance,
  ContractInstance,
  ContractInstanceWithAddress,
  getContractClassFromArtifact,
  getContractInstanceFromInstantiationParams,
} from "@aztec/stdlib/contract"
import { Fr } from "@aztec/aztec.js/fields"
import { type PublicKey } from "@aztec/stdlib/keys"
import { TxReceipt } from "@aztec/aztec.js/tx"
import { Contract, ContractBase } from "@aztec/aztec.js/contracts"
import { TxEffect, TxHash } from "@aztec/stdlib/tx"
import assert from "assert"
import { Buffer } from "buffer"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { siloNullifier } from "@aztec/stdlib/hash"
import { MerkleTreeId } from "@aztec/stdlib/trees"
import { PaylinkProcessorFactory } from "./paylink/PaylinkProcessorFactory.js"
import {
  CommitmentInput,
  ClaimInput,
  type ClaimService,
  type ClaimSubmitContext,
} from "./paylink/types.js"
import { preparePaylinkClaimSubmit } from "./paylink/paylinkClaimSubmit.js"
import { encodePaylinkInline, decodePaylinkInline } from "./paylink/paylinkInlineCodec.js"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { PaylinkDirectClaimService, PaylinkEmailClaimService } from "./index.js"
import { assertNotCancelled } from "../obsidion/cancel/abort.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { DepositSpendMetadataResolver } from "../oxide/index.js"
import type { TeeSigner } from "@oxide/oxide-lib/types.js"
import {
  registerPaylinkContractWithKeys,
  reconstructPaylinkPublicKeys,
  derivePaylinkKeys,
  derivePaylinkTaggingPublicKey,
  type PaylinkKeyMaterial,
} from "./paylink/paylinkKeys.js"
import { buildPaylinkNoteView, type PaylinkNoteView } from "./paylink/paylinkNoteData.js"

export type { PaylinkNoteView } from "./paylink/paylinkNoteData.js"

// Paylink claim-link domain. Prod default; override per environment via the
// PAYLINK_DOMAIN env var (e.g. https://claim.staging.zk.money for staging), mirroring the
// backend's ALLOWED_PAYLINK_DOMAINS env pattern.
const DOMAIN = process.env.PAYLINK_DOMAIN ?? "https://paylink.zk.money"

export type PaylinkInitParams = {
  // the amount of the paylink
  amount: bigint
  // the hash is what data is being committed to, for alpha this will the email/ name/ H(name, DOB, etc)
  hash: FieldLike
  // the token that is being used for the paylink, for alpha this will be constant
  token: AztecAddress
  // Optional zk proof verifying-key hash. Email paylinks require this and bind
  // it into the PaylinkNote; other flavours leave the note field as zero.
  vkey_hash?: FieldLike
  // these are the timestamps that the claimer has the claim the paylink
  // within, this also defines the rules on refunds and cancelling the paylink
  from_claimable: bigint
  until_claimable: bigint
  // There may be occassions where the is a paylink where there is not an asssoicated registry
  // contract that is needed to verify some of the data in the proof provided by the claimer.
  registry_address?: AztecAddress
  paylinkKeys?: PaylinkKeyMaterial
}

// These should match the contract name type

export type PaylinkParams = {
  secret: Fr
  initHash: Fr
  txHash: string
  paylinkType: string
  amount: bigint
  commitment?: FieldLike
  // Plaintext claim email (email flavor). Display hint so the claimer knows which
  // account to sign in with; the commitment is what the contract enforces.
  email?: string
  // The only public key a paylink can't derive from `secret`
  taggingPublicKey: PublicKey
  // Creator-only: the tagging secret behind `taggingPublicKey`.
  taggingSecret?: Fr
}

/** ClaimFPC sponsorship inputs for the `NO_FROM` paylink legs — see {@link ClaimSponsorContext}. */
export type PaylinkSponsorContext = ClaimSponsorContext

export class PaylinkService extends ServiceBase {
  private sender: Account
  private tokenService: TokenService
  private contractService: ContractService // could also just get it from the singleton
  private registryAddress?: AztecAddress // For email and identity verification
  public txEffect?: TxEffect

  constructor(
    wallet: ObsidionWallet,
    sender: Account,
    tokenService: TokenService,
    contractService: ContractService,
    registryAddress?: AztecAddress,
    teeSigner?: TeeSigner,
  ) {
    super(wallet, teeSigner)
    this.sender = sender
    this.tokenService = tokenService
    this.contractService = contractService
    this.registryAddress = registryAddress
  }

  /**
   * Single source of truth for `ClaimSubmitContext` shape, used by both
   * `claimPaylink` (claim path) and `refundPaylink` (refund path). Keeps
   * the field set aligned between the two routers and the
   * `preparePaylinkClaimSubmit` consumer.
   */
  private buildClaimSubmitContext(args: {
    paylinkInstance: ContractInstanceWithAddress
    paylinkKeys: PaylinkKeyMaterial
    depositTxHash: TxHash
    feePaymentMethod?: FeePaymentMethod
  }): ClaimSubmitContext {
    return {
      tokenService: this.tokenService,
      teeSigner: this.getTeeSigner(),
      paylinkInstance: args.paylinkInstance,
      paylinkKeys: args.paylinkKeys,
      depositTxHash: args.depositTxHash,
      feePaymentMethod: args.feePaymentMethod,
    }
  }

  /**
   * Compute commitment hash for a paylink based on its type
   * Delegates to the appropriate processor
   * @param paylinkType - The type of paylink ("email")
   * @param input - Type-specific input (email string)
   * @returns Promise resolving to the commitment hash as Fr
   *
   * @example
   * const emailHash = await service.computeCommitmentHash("email", "user@example.com")
   */
  public async computeCommitmentHash(
    paylinkType: ContractName,
    input?: CommitmentInput,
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
    return processor.getConstructorArgs({ ...args, sender: this.sender?.getAddress() })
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
   * @param paylinkType - The type of paylink ("email", "direct")
   * @param claimParams - Common claim parameters (secret, addresses, recipient)
   * @param proof - Type-specific proof data (JWT for email)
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
    // The link carries only the tagging public key; rebuild the full PublicKeys
    // from `secret` so address computation and spend metadata match the deposit.
    const publicKeys = await reconstructPaylinkPublicKeys(
      claimParams.secret,
      claimParams.taggingPublicKey,
    )
    const paylinkKeys = { secretKey: claimParams.secret, publicKeys }
    const { contract: contractInstance, instance } = await this.reconstructPaylinkContract(
      paylinkType,
      claimParams.secret,
      claimParams.initHash,
      publicKeys,
    )

    // Pre-leaf cancel gate. Closes the seconds-long window between
    // `consumeNote` (node RPCs + PXE simulation) and leaf dispatch where
    // `withProvingScope` finally opens. An ids-first Back during this window
    // calls `useInFlowCancel.cancel()` → `'no-active-prove'`; without this
    // gate the hook silent-no-ops while the leaf continues and submits.
    // Throws the MARKED variant so the hook catch can distinguish
    // hook-owned terminalize from orchestrator-owned terminalize.
    assertNotCancelled(options)

    // Prepare the proof data using the processor
    const preparedProof = await this.prepareClaimInputs(paylinkType, proof)

    // Get the appropriate service and call claimPayment
    const service = this.getClaimService(paylinkType)

    // Build the `submitContext` once and thread it through. Leaves do NOT
    // construct any of these themselves — keeping ownership in the router
    // avoids per-flavor drift and lets test fixtures stub the bag in one
    // place. `preparePaylinkClaimSubmit` (called by each leaf) builds the
    // paylink-flavoured spend-metadata resolver internally from the secret /
    // instance / deposit-tx-hash carried here.
    const submitContext = this.buildClaimSubmitContext({
      paylinkInstance: instance,
      paylinkKeys,
      depositTxHash: new TxHash(Fr.fromString(claimParams.txHash)),
      feePaymentMethod: options?.sendOptions?.fee?.paymentMethod,
    })

    const result = await service.claimPayment(
      contractInstance,
      preparedProof,
      this.sender,
      submitContext,
      options,
    )

    return result
  }

  public async reconstructPaylinkContract(
    paylinkType: ContractName,
    secret: Fr,
    initHash: Fr,
    publicKeys: PaylinkKeyMaterial["publicKeys"],
  ): Promise<{ contract: ContractBase; instance: ContractInstanceWithAddress }> {
    const artifact = await this.contractService.getArtifactForContract(paylinkType)

    // Register the contract (constant for all types) — keep the instance so the
    // caller can derive `CompleteAddress` for the paylink spend-metadata resolver.
    const instance = await this.registerPaylinkContract(secret, initHash, artifact, publicKeys)

    // Create ContractBase instance for consuming the note
    const contract = Contract.at(instance.address, artifact, this.wallet)

    return { contract, instance }
  }

  /**
   * Refund a paylink — pre-claim (during the grace period) or post-claim
   * (after the claim window closes). Both flavours mint a destination note
   * back to the depositor via the asserted-token
   * `transfer(paylink, depositor, amount)` invoked inside
   * `execute_refund`.
   *
   * Dispatch shares the `outerCall` preparation pipeline with claim — the
   * inner-amount asserts run on-chain via the consumed note's amount, so
   * no `amount` parameter is needed at the TS layer.
   */
  public async refundPaylink(
    paylinkType: ContractName,
    secret: Fr,
    initHash: Fr,
    taggingSecret: Fr,
    txHash: TxHash,
    gracePeriod: boolean,
    options?: MethodOptions,
  ) {
    // The depositor refunds, so they hold the tagging secret (stored at create
    // time). Rebuild the full key material from `secret` + `taggingSecret`: the
    // reconstructed address matches the deposit's, and the spend carries the real
    // master tagging secret key rather than a placeholder derived from `secret`.
    const paylinkKeys = await derivePaylinkKeys({ secretKey: secret, taggingSecret })

    const { contract: contractInstance, instance } = await this.reconstructPaylinkContract(
      paylinkType,
      secret,
      initHash,
      paylinkKeys.publicKeys,
    )

    // Pre-leaf cancel gate. PaylinkService is both router AND leaf for
    // refund (no per-flavor service). Same gate semantics as `claimPaylink`:
    // throw the MARKED AbortError so the hook catch routes the
    // terminalize through the hook-owned path.
    assertNotCancelled(options)

    // Email refunds take an explicit sender (`#[authorize_once]` — sponsorable); the
    // self-refund path here passes nonce 0. Direct refunds stay msg_sender-gated, no args.
    const refundArgs =
      paylinkType === DEFAULT_CONTRACTS.paylinkEmail ? [this.sender.getAddress(), 0] : []
    const interaction = gracePeriod
      ? contractInstance.methods.refund_pre_claim!(...refundArgs)
      : contractInstance.methods.refund_post_claim!(...refundArgs)

    const submitContext = this.buildClaimSubmitContext({
      paylinkInstance: instance,
      paylinkKeys,
      depositTxHash: txHash,
      feePaymentMethod: options?.sendOptions?.fee?.paymentMethod,
    })

    const { initFn, buildResult, sendOptions } = await preparePaylinkClaimSubmit({
      wallet: this.wallet,
      node: this.wallet.node,
      interaction,
      batchSender: this.sender.getAddress(),
      submitContext,
      options,
    })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
      operationId: options?.operationId,
      kind: options?.kind,
      // Forward the cancel predicate so a confirm→sign-window cancel on refund
      // aborts before the passkey sheet (mirrors createPaylinkContract / send).
      isCancelled: options?.isCancelled,
    })
  }

  // TODO: this is going to take alot of work to clean up and not just be happy path
  public async createPaylinkContract(
    args: PaylinkInitParams,
    paylinkType: ContractName,
    options?: MethodOptions<{
      resolveSpendMetadata?: SpendMetadataResolver
      resolveDepositSpendMetadata?: DepositSpendMetadataResolver
    }>,
  ) {
    // All paylink contracts share the `#[initializer] fn deposit(...)` shape
    // — no separate constructor path. The contract name is the paylink type
    // verbatim.
    const constructorArgs = this.getConstructorArgs(paylinkType, args)

    // `args.token` has two consumers that MUST agree
    assert(
      args.token.equals(this.tokenService.tokenAddress),
      `paylink token ${args.token.toString()} does not match the wallet's token ${this.tokenService.tokenAddress.toString()}`,
    )

    // Every paylink carries a separate tagging secret, so its address derives
    // from a tagging key independent of `secret`. Auto-generate the key material
    // when the caller doesn't supply it; the resulting `taggingPublicKey` rides
    // the share link and is what claim/refund use to reconstruct the address.
    const paylinkKeys = args.paylinkKeys ?? (await derivePaylinkKeys())

    const { instance, secret, artifact } = await this.getContractInstance(
      paylinkType,
      constructorArgs,
      "deposit",
      paylinkKeys,
    )

    await registerPaylinkContractWithKeys({
      wallet: this.wallet,
      instance,
      artifact,
      keyMaterial: paylinkKeys,
    })

    // create the auth witness for the token transfer inside deposit. Paylink's
    // `deposit` initializer calls `OxideToken::transfer(
    // sender, paylink, amount)`. Inside the token, `_validate_from_private`
    // sees `from = sender ≠ msg_sender = paylink`, so it falls through to the
    // authwit branch — this witness is what satisfies it.
    const authwit = await this.tokenService.constructTransferCallAuthwit(
      args.amount,
      this.sender.getAddress(),
      instance.address,
    )

    const contract = Contract.at(instance.address, artifact, this.wallet)

    // Paylink deposit nullifies sender notes via the inner
    // `transfer(sender, paylink, amount)` call inside the
    // asserted token. `prepareDepositSubmit` wraps `buildTeeOperation` with a
    // `kind: 'outerCall'` op so the seed / TEE notes / TEE metadata /
    // strict-mode capsules are populated for the inner call — without this,
    // the token contract's `capsules::load(...).unwrap()` reverts on
    // `AssertedNote::create`. The outer call is the paylink's
    // `deposit(...)` initializer; the token's `_validate_from_private` authwit
    // branch is satisfied by `authwit`.
    const depositInteraction = contract.methods.deposit!(...constructorArgs)
    const { batchCall, sendOpts } = await prepareDepositSubmit({
      wallet: this.wallet,
      node: this.wallet.node,
      sender: this.sender.getAddress(),
      teeSigner: this.getTeeSigner(),
      tokenContract: await this.tokenService.getTokenContract(),
      depositInteraction,
      paylinkInstance: instance,
      authwit,
      // Pin `kind` so the benchmark TEE-leg flow tag matches the prove-leg
      // (the dispatch below hardcodes `kind: "paylink-create"`); otherwise a
      // TEE-only orphan sample would fall back to the "send" default.
      options: {
        ...options,
        kind: "paylink-create",
        // The funding pull may lazily consume the sender's unclaimed deposits.
        resolveDepositSpendMetadata:
          options?.resolveDepositSpendMetadata ??
          (this.sender instanceof ObsidionAccount
            ? await this.sender.makeDepositSpendMetadataResolver()
            : undefined),
      },
    })

    // Pre-dispatch cancel gate #2 (immediate-cancel-dismiss plan, 2026-05-12).
    // Closes the post-prep / pre-`sendAndWait` window — the last seam before
    // sim + TEE sign + prove start inside `wallet.sendTx`. Mirrors the gate
    // in every other TEE dispatch path. Gate #1 fires inside
    // `prepareDepositSubmit` before the staged batch is assembled.
    //
    // A cancel arriving AFTER this gate is still honored up to the passkey sign:
    // `isCancelled` is forwarded through `sendAndWait` into `wallet.sendTx`, where
    // the pre-sign guard (before `createAuthWit`) aborts before the OS sheet. Two
    // narrow residuals remain, both inherent and pre-existing: a tiny post-sign,
    // pre-proving-scope window, and the un-abortable OS sheet once it is up.
    assertNotCancelled(options)

    // Route the staged deposit (sim-shape batch + `sendOpts.finalize`, which
    // carries the TEE pipeline) through the shared `sendAndWait` seam
    // (NO_WAIT under the hood — exactly like the legacy direct
    // `wallet.sendTx` path), unifying paylink-create onto the same send
    // abstraction every other Oxide flow uses. `silent: true` suppresses all
    // of `sendAndWait`'s own progress/status emissions so this stays
    // behavior-neutral vs. the old direct path (which emitted none): no
    // service-emitted status row, no Mining stage-complete, no reset-on-error.
    //
    // KNOWN DELTA vs. the old direct path (accepted): the old path passed no
    // `fee` to `wallet.sendTx`, so gas limits were the simulation-derived
    // exact estimate + the finalizer's declared delta. Through `sendAndWait`,
    // the payment method's own `getGasSettings()` (fallback maximums) reaches
    // `sendTx` as caller-supplied gasSettings and wins the override branch —
    // exactly as it already does for send/withdraw/claim/refund. Create now
    // converges with every other staged flow instead of being the one path
    // on exact limits.
    // `operationId` / `kind` still thread through to `wallet.sendTx` for
    // proving-scope registration (identical to the old path). See
    // `ServiceBase.sendAndWait`.
    const result = this.sendAndWait(
      async () => ({ interaction: batchCall, sendOpts }),
      ({ txHash, receipt }) => ({ txHash, receipt }),
      {
        sendOptions: {
          from: this.sender.getAddress(),
          additionalScopes: [instance.address],
          // Self-tag the deposit notes (paylink → paylink) so a cold claimer
          // discovers them via the reconstructed paylink keystore account — no
          // registerSender(creator) needed.
          sendMessagesAs: instance.address,
        },
        operationId: options?.operationId,
        kind: "paylink-create",
        silent: true,
        // Lazy-start: forward the confirm gate so `wallet.sendTx` blocks
        // sign/prove/submit until the UI resolves it. Already on
        // `BaseServiceMethodOptions`; behavior-neutral when absent.
        confirmGate: options?.confirmGate,
        // Forward the cancel predicate to `wallet.sendTx`'s pre-sign guard so a
        // confirm→sign-window cancel aborts before the passkey sheet.
        isCancelled: options?.isCancelled,
      },
    )

    // `sendAndWait` eagerly starts the receipt-wait (`txPromise`) — a
    // detached `waitForTx` poll that the legacy direct `wallet.sendTx(NO_WAIT)`
    // path did NOT start. It self-terminates once the deposit mines (seconds
    // in practice) and is bounded by `TESTNET_TIMEOUT`; we accept this benign
    // background poll as the cost of unifying onto `sendAndWait`. We return
    // off `sentTx` and never await `txPromise`, so attach a no-op catch to
    // swallow a late mining-failure rejection — otherwise it would surface as
    // an unhandled promise rejection after this method has already returned.
    result.txPromise.catch(() => {})

    // `sentTx` resolves only AFTER `aztecNode.sendTx` returns (post-submit,
    // pre-mining), preserving the invariant that the shareable URL is never
    // produced before the deposit tx is actually submitted.
    const sent = await result.sentTx

    const txHash = sent.txHash

    const taggingPublicKey =
      paylinkKeys.taggingPublicKey ??
      (paylinkKeys.taggingSecret !== undefined
        ? await derivePaylinkTaggingPublicKey(paylinkKeys.taggingSecret)
        : undefined)
    assert(
      taggingPublicKey,
      "paylink key material lacks a tagging key — pass taggingPublicKey or taggingSecret",
    )

    const paylinkParams: PaylinkParams = {
      secret: secret,
      initHash: instance.initializationHash,
      txHash: txHash,
      paylinkType: paylinkType,
      amount: args.amount,
      commitment: args.hash,
      taggingPublicKey,
      taggingSecret: paylinkKeys.taggingSecret,
    }

    return paylinkParams
  }

  // For a paylink escrow contract, if we dont want to deploy the contract,
  // we are going to need to create the contract instance that we are going to register in
  // the pxe before sending the initialization transaction
  public async getContractInstance(
    escrowtype: ContractName,
    constructorArgs: unknown[],
    initializerName: string | undefined,
    paylinkKeys: PaylinkKeyMaterial,
  ) {
    const secret = paylinkKeys.secretKey

    const artifact = await this.contractService.getArtifactForContract(escrowtype)

    const instance = await getContractInstanceFromInstantiationParams(artifact, {
      constructorArgs,
      salt: new Fr(0n),
      publicKeys: paylinkKeys.publicKeys,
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
    taggingPublicKey: PublicKey,
  ): Promise<AztecAddress> {
    const artifact = await this.contractService.getArtifactForContract(paylinkType)
    const classID = (await getContractClassFromArtifact(artifact)).id
    const contractPublicKeys = await reconstructPaylinkPublicKeys(contractSecret, taggingPublicKey)

    const preInstance: ContractInstance = {
      currentContractClassId: classID,
      originalContractClassId: classID,
      initializationHash: initHash,
      publicKeys: contractPublicKeys,
      salt: new Fr(0n),
      deployer: AztecAddress.ZERO,
      version: 2,
      immutablesHash: Fr.ZERO,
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
    taggingPublicKey: PublicKey,
  ): Promise<boolean> {
    const contractAddress = await this.getContractAddress(
      paylinkType,
      initHash,
      contractSecret,
      taggingPublicKey,
    )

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

  /**
   * Discover the paylink escrow note in the PXE via the contract's `sync_note()` utility.
   */
  public async sync_note(
    paylinkType: ContractName,
    secret: Fr,
    initHash: Fr,
    taggingPublicKey: PublicKey,
    account: Account = this.sender,
  ): Promise<PaylinkNoteView> {
    const publicKeys = await reconstructPaylinkPublicKeys(secret, taggingPublicKey)
    const { contract } = await this.reconstructPaylinkContract(
      paylinkType,
      secret,
      initHash,
      publicKeys,
    )

    if (!contract.methods.sync_note) {
      throw new Error(`Contract ${paylinkType} does not expose sync_note()`)
    }

    const sim = await contract.methods.sync_note!().simulate({
      from: account.getAddress(),
      additionalScopes: [contract.address],
    })

    return buildPaylinkNoteView(sim.result)
  }

  /**
   * Generate a self-contained payment link. The whole reconstruction payload rides inline in
   * the URL fragment as plaintext CBOR — no server, no encryption (the link is a bearer secret).
   * @param params - Paylink parameters to encode
   * @returns the payment link URL
   */
  public async generatePaymentLink(params: PaylinkParams): Promise<string> {
    // URL: <PAYLINK_DOMAIN>/claim#<base64url-cbor> (default paylink.zk.money). The payload rides in
    // the fragment so it never reaches a static host's request logs or Referer headers.
    return `${DOMAIN}/claim#${encodePaylinkInline(params)}`
  }

  /**
   * Parse a payment link URL back into paylink params by decoding its fragment. No network call.
   * Fails closed on malformed/oversized input (see the codec).
   * @param url - The payment link URL
   */
  public static async parsePaylinkUrl(url: string): Promise<PaylinkParams> {
    const fragment = new URL(url).hash.substring(1) // strip '#'
    if (!fragment) throw new Error("Invalid paylink URL format")
    return decodePaylinkInline(fragment)
  }

  /**
   * Register a paylink contract instance using initHash and classID.
   * This works for both deployed and non-deployed contracts.
   */
  private async registerPaylinkContract(
    secret: Fr,
    initHash: Fr,
    artifact: ContractArtifact,
    publicKeys: PaylinkKeyMaterial["publicKeys"],
  ): Promise<ContractInstanceWithAddress> {
    const classID = (await getContractClassFromArtifact(artifact)).id

    const preInstance: ContractInstance = {
      currentContractClassId: classID,
      originalContractClassId: classID,
      initializationHash: initHash,
      publicKeys,
      salt: new Fr(0n),
      deployer: AztecAddress.ZERO,
      version: 2,
      immutablesHash: Fr.ZERO,
    }
    const address = await computeContractAddressFromInstance(preInstance)

    const instance: ContractInstanceWithAddress = { ...preInstance, address }

    await registerPaylinkContractWithKeys({
      wallet: this.wallet,
      instance,
      artifact,
      keyMaterial: { secretKey: secret, publicKeys },
    })

    return instance
  }

  // ─── ClaimFPC-sponsored (NO_FROM) legs ──────────────────────────────────────

  /**
   * The sender as its concrete alpha account — the sponsored legs need the
   * `authProvider` (intents-only signing) and spend-metadata resolver that the
   * base `Account` type doesn't surface.
   */
  private asObsidionAccount(): ObsidionAccount {
    if (!(this.sender instanceof ObsidionAccount)) {
      throw new Error("sponsored paylinks require an ObsidionAccount sender")
    }
    return this.sender
  }

  /**
   * ClaimFPC-sponsored, TEE-attested paylink creation (direct, or email when
   * `args.email` is set). Mirrors `createPaylinkContract`'s key/instance setup,
   * but instead of paying through the sender's account it wraps the escrow
   * `deposit` in a ClaimFPC batch and submits NO_FROM; the escrow pulls funding
   * from the sender via the collapsed authwit. Returns the reconstruction
   * params for the share link.
   */
  public async createSponsoredPaylink(
    args: {
      amount: bigint
      token: AztecAddress
      until_claimable: bigint
      /** Claims open at this timestamp; before it only the grace refund can spend. Default 0 = claimable immediately. */
      from_claimable?: bigint
      /** Lock the claim to this email (zkJWT-gated at claim). Absent = direct flavor. */
      email?: { address: string; registryAddress: AztecAddress; vkeyHash: FieldLike }
    },
    sponsor: PaylinkSponsorContext,
    options?: { operationId?: string },
  ): Promise<PaylinkParams> {
    assert(
      args.token.equals(this.tokenService.tokenAddress),
      `paylink token ${args.token.toString()} does not match the wallet's token ${this.tokenService.tokenAddress.toString()}`,
    )
    const account = this.asObsidionAccount()
    const user = account.getAddress()
    const { chainId, version } = await chainInfoFields(this.wallet)

    const paylinkType = args.email
      ? DEFAULT_CONTRACTS.paylinkEmail
      : DEFAULT_CONTRACTS.paylinkDirect
    const commitment = await this.computeCommitmentHash(paylinkType, args.email?.address)

    // Counterfactual escrow — fixed salt/deployer so the link fragment alone
    // reconstructs the address.
    const paylinkKeys = await derivePaylinkKeys()
    const depositArgs = this.getConstructorArgs(paylinkType, {
      amount: args.amount,
      hash: commitment,
      token: args.token,
      from_claimable: args.from_claimable ?? 0n,
      until_claimable: args.until_claimable,
      ...(args.email
        ? { registry_address: args.email.registryAddress, vkey_hash: args.email.vkeyHash }
        : {}),
    })
    const artifact = await this.contractService.getArtifactForContract(paylinkType)
    const instance = await getContractInstanceFromInstantiationParams(artifact, {
      constructorArgs: depositArgs,
      constructorArtifact: "deposit",
      salt: new Fr(0n),
      publicKeys: paylinkKeys.publicKeys,
    })
    await registerPaylinkContractWithKeys({
      wallet: this.wallet,
      instance,
      artifact,
      keyMaterial: paylinkKeys,
    })
    // Oxide-token notes are discovered only via sender tags; the deposit tags them sender = escrow.
    await this.wallet.registerSender(instance.address)
    const escrow = Contract.at(instance.address, artifact, this.wallet)

    const token = await this.tokenService.getTokenContract()
    const fpcArtifact = await registerSponsorFpc(this.wallet, sponsor)

    // One passkey signature covers the funding-pull intent AND unlocks the session.
    const pull = token.methods.transfer!(user, instance.address, args.amount, 0)
    const intentHash = await computeAuthWitMessageHash(
      { caller: instance.address, action: pull },
      { chainId, version },
    )
    const combinedWitness = await account
      .getAuthProvider()
      .createAuthWit(await computeIntentsOnlySignatureHash([intentHash]))

    const accountCall = await buildAccountBatchCall(
      this.wallet,
      this.contractService,
      user,
      [intentHash],
      sponsor.subscribe?.setupPubkey,
    )
    const op = await buildSponsoredTeeOperation(
      {
        wallet: this.wallet,
        node: this.wallet.node as never,
        operationId: options?.operationId,
        benchmarkFlow: "paylink-create",
      },
      {
        fpcAddress: sponsor.fpcAddress,
        fpcArtifact,
        user,
        tokenContract: token,
        signer: this.getTeeSigner(),
        operations: [
          {
            kind: "outerCall",
            interaction: escrow.methods.deposit!(...depositArgs),
            additionalScopes: [instance.address],
          },
        ],
        buildOperationCall,
        resolveSpendMetadata: await account.makeSpendMetadataResolver(),
        // The funding pull may lazily consume the sender's unclaimed deposits.
        resolveDepositSpendMetadata: await account.makeDepositSpendMetadataResolver(),
        operationClassWitnesses: [await contractClassWitness(instance)],
        accountCall,
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
        claim: sponsor.subscribe?.claim,
      },
    )

    const sent = await this.wallet.sendTx(op.payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [sponsor.fpcAddress, user, ...op.sendOpts.additionalScopes],
      finalize: op.sendOpts.finalize,
      fee: op.sendOpts.fee,
      operationId: options?.operationId,
      kind: "paylink-create",
    })
    const txHash = (
      sent as { receipt?: { txHash?: { toString(): string } } }
    ).receipt?.txHash?.toString()
    if (!txHash) throw new Error("sponsored paylink create returned no tx hash")

    return {
      secret: paylinkKeys.secretKey,
      initHash: instance.initializationHash,
      txHash,
      paylinkType,
      amount: args.amount,
      commitment,
      email: args.email?.address,
      taggingPublicKey: paylinkKeys.taggingPublicKey,
      taggingSecret: paylinkKeys.taggingSecret,
    }
  }

  /**
   * ClaimFPC-sponsored, TEE-attested DIRECT paylink claim. The claim is
   * authorized BY the recipient (msg_sender is the FPC), so the escrow consumes
   * the recipient's authwit over the fresh-nonce'd claim intent. Returns the
   * claim tx hash.
   */
  public async claimSponsoredPaylink(
    claimParams: PaylinkParams,
    sponsor: PaylinkSponsorContext,
    options?: { operationId?: string },
  ): Promise<string> {
    const account = this.asObsidionAccount()
    const user = account.getAddress()
    const { chainId, version } = await chainInfoFields(this.wallet)

    const publicKeys = await reconstructPaylinkPublicKeys(
      claimParams.secret,
      claimParams.taggingPublicKey,
    )
    const paylinkType = claimParams.paylinkType as ContractName
    const { instance } = await this.reconstructPaylinkContract(
      paylinkType,
      claimParams.secret,
      claimParams.initHash,
      publicKeys,
    )
    await this.wallet.registerSender(instance.address)
    const artifact = await this.contractService.getArtifactForContract(paylinkType)
    const escrow = Contract.at(instance.address, artifact, this.wallet)

    const token = await this.tokenService.getTokenContract()
    const fpcArtifact = await registerSponsorFpc(this.wallet, sponsor)

    const claimInteraction = escrow.methods.claim!(user, Fr.random())
    const claimIntentHash = await computeAuthWitMessageHash(
      { caller: sponsor.fpcAddress, action: claimInteraction },
      { chainId, version },
    )
    const combinedWitness = await account
      .getAuthProvider()
      .createAuthWit(await computeIntentsOnlySignatureHash([claimIntentHash]))

    const accountCall = await buildAccountBatchCall(
      this.wallet,
      this.contractService,
      user,
      [claimIntentHash],
      sponsor.subscribe?.setupPubkey,
    )
    const op = await buildSponsoredTeeOperation(
      {
        wallet: this.wallet,
        node: this.wallet.node as never,
        operationId: options?.operationId,
        benchmarkFlow: "paylink-claim",
      },
      {
        fpcAddress: sponsor.fpcAddress,
        fpcArtifact,
        user,
        tokenContract: token,
        signer: this.getTeeSigner(),
        operations: [
          {
            kind: "outerCall",
            interaction: claimInteraction,
            additionalScopes: [instance.address],
          },
        ],
        buildOperationCall,
        resolveSpendMetadata: makePaylinkSpendMetadataResolver(
          instance,
          TxHash.fromString(claimParams.txHash),
          {
            secretKey: claimParams.secret,
            publicKeys: instance.publicKeys,
          },
        ),
        operationClassWitnesses: [await contractClassWitness(instance)],
        accountCall,
        intentHashes: [claimIntentHash],
        combinedAuthWitness: combinedWitness,
        claim: sponsor.subscribe?.claim,
      },
    )

    const sent = await this.wallet.sendTx(op.payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [sponsor.fpcAddress, user, ...op.sendOpts.additionalScopes],
      finalize: op.sendOpts.finalize,
      fee: op.sendOpts.fee,
      operationId: options?.operationId,
      kind: "paylink-claim",
    })
    const txHash = (
      sent as { receipt?: { txHash?: { toString(): string } } }
    ).receipt?.txHash?.toString()
    if (!txHash) throw new Error("sponsored paylink claim returned no tx hash")
    return txHash
  }

  /**
   * ClaimFPC-sponsored, TEE-attested EMAIL paylink refund. The refund is
   * authorized BY the original sender (msg_sender is the FPC), so the escrow
   * consumes the sender's authwit over the fresh-nonce'd refund intent;
   * `execute_refund` still binds the payout to the note's sender_hash.
   * `gracePeriod` selects refund_pre_claim (before from_claimable) vs
   * refund_post_claim (after until_claimable). Returns the refund tx hash.
   */
  public async refundSponsoredPaylink(
    claimParams: PaylinkParams,
    gracePeriod: boolean,
    sponsor: PaylinkSponsorContext,
    options?: { operationId?: string },
  ): Promise<string> {
    // Direct links don't need a sponsored refund (anyone with the link — the
    // creator included — can sponsored-claim it back), and their refund fns
    // are still msg_sender-gated and un-whitelisted.
    assert(
      claimParams.paylinkType === DEFAULT_CONTRACTS.paylinkEmail,
      `sponsored refund supports only email paylinks, got ${claimParams.paylinkType}`,
    )
    const account = this.asObsidionAccount()
    const user = account.getAddress()
    const { chainId, version } = await chainInfoFields(this.wallet)

    const publicKeys = await reconstructPaylinkPublicKeys(
      claimParams.secret,
      claimParams.taggingPublicKey,
    )
    const paylinkType = claimParams.paylinkType as ContractName
    const { instance } = await this.reconstructPaylinkContract(
      paylinkType,
      claimParams.secret,
      claimParams.initHash,
      publicKeys,
    )
    await this.wallet.registerSender(instance.address)
    const artifact = await this.contractService.getArtifactForContract(paylinkType)
    const escrow = Contract.at(instance.address, artifact, this.wallet)

    const token = await this.tokenService.getTokenContract()
    const fpcArtifact = await registerSponsorFpc(this.wallet, sponsor)

    const refundInteraction = gracePeriod
      ? escrow.methods.refund_pre_claim!(user, Fr.random())
      : escrow.methods.refund_post_claim!(user, Fr.random())
    const refundIntentHash = await computeAuthWitMessageHash(
      { caller: sponsor.fpcAddress, action: refundInteraction },
      { chainId, version },
    )
    const combinedWitness = await account
      .getAuthProvider()
      .createAuthWit(await computeIntentsOnlySignatureHash([refundIntentHash]))

    const accountCall = await buildAccountBatchCall(
      this.wallet,
      this.contractService,
      user,
      [refundIntentHash],
      sponsor.subscribe?.setupPubkey,
    )
    const op = await buildSponsoredTeeOperation(
      {
        wallet: this.wallet,
        node: this.wallet.node as never,
        operationId: options?.operationId,
        benchmarkFlow: "paylink-refund",
      },
      {
        fpcAddress: sponsor.fpcAddress,
        fpcArtifact,
        user,
        tokenContract: token,
        signer: this.getTeeSigner(),
        operations: [
          {
            kind: "outerCall",
            interaction: refundInteraction,
            additionalScopes: [instance.address],
          },
        ],
        buildOperationCall,
        resolveSpendMetadata: makePaylinkSpendMetadataResolver(
          instance,
          TxHash.fromString(claimParams.txHash),
          {
            secretKey: claimParams.secret,
            publicKeys: instance.publicKeys,
          },
        ),
        operationClassWitnesses: [await contractClassWitness(instance)],
        accountCall,
        intentHashes: [refundIntentHash],
        combinedAuthWitness: combinedWitness,
        claim: sponsor.subscribe?.claim,
      },
    )

    const sent = await this.wallet.sendTx(op.payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [sponsor.fpcAddress, user, ...op.sendOpts.additionalScopes],
      finalize: op.sendOpts.finalize,
      fee: op.sendOpts.fee,
      operationId: options?.operationId,
      kind: "paylink-refund",
    })
    const txHash = (
      sent as { receipt?: { txHash?: { toString(): string } } }
    ).receipt?.txHash?.toString()
    if (!txHash) throw new Error("sponsored paylink refund returned no tx hash")
    return txHash
  }
}
