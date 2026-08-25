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
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
} from "../feePaymentMethod/claimSponsoredCall.js"
import { claimFpcSponsoredFee } from "../feePaymentMethod/claimFpcBatchGas.js"
import { MethodOptions, ServiceBase } from "./ServiceBase.js"
import { prepareDepositSubmit } from "./paylink/paylinkDepositSubmit.js"
import { TokenService } from "./TokenService.js"
import { ContractArtifact, FieldLike } from "@aztec/aztec.js/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractService, DEFAULT_CONTRACTS, ContractName } from "@obsidion/contracts"
import { emptyTransferMeta, EXPECTED_PAYLINK_CLASS_IDS } from "@obsidion/core/constants"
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
import { Contract, ContractBase, ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import { TxEffect, TxHash } from "@aztec/stdlib/tx"
import assert from "assert"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { computeSiloedPrivateInitializationNullifier, siloNullifier } from "@aztec/stdlib/hash"
import { epochDay } from "../utils/helper.js"
import { MerkleTreeId } from "@aztec/stdlib/trees"
import { PaylinkProcessorFactory } from "./paylink/PaylinkProcessorFactory.js"
import {
  MAX_SPLIT_MEMBERS,
  padSplitMembers,
  SPLIT_MODE_CODES,
  splitModeFromCode,
} from "./paylink/processors/SplitPaylinkProcessor.js"
import {
  assertGroupPayoutLegs,
  padGroupPayoutLegs,
  parseGroupSalt,
} from "./paylink/processors/GroupPaylinkProcessor.js"
import {
  buildDistributeSignatures,
  padSplitSignerPubkeys,
  type PotMemberSignature,
} from "./paylink/potSigning.js"
import type {
  GroupContribution,
  GroupPayout,
  GroupPayoutMode,
  GroupPayoutRecord,
  GroupSignature,
  GroupStatus,
  SplitLinkStatus,
  SplitPayoutMode,
} from "@obsidion/core/types"
import {
  CommitmentInput,
  ClaimInput,
  type ClaimService,
  type ClaimSubmitContext,
  type ZkProofClaimInput,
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
  computeEscrowTagSecret,
  registerEscrowTagSecret,
  registerPaylinkContractWithKeys,
  reconstructPaylinkPublicKeys,
  deriveDeterministicPaylinkKeys,
  derivePaylinkKeys,
  derivePaylinkTaggingPublicKey,
  MAX_PAYLINK_NONCES_PER_DAY,
  type PaylinkDerivedKeyMaterial,
  type PaylinkKeyMaterial,
} from "./paylink/paylinkKeys.js"
import { buildPaylinkNoteView, type PaylinkNoteView } from "./paylink/paylinkNoteData.js"
import {
  findDepositTxHash,
  PAYLINK_NONCE_EPOCH_DAY,
  scanPaylinkEscrows,
} from "./paylink/paylinkRecovery.js"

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
  // Bring-your-own key material, bypassing derivation. Wins over `masterSecret`. No production
  // caller sets this; tests use it to exercise claimer-side reconstruction with pre-known keys.
  paylinkKeys?: PaylinkKeyMaterial
  masterSecret?: Fr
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
  // Split flavor: the member roster (slot 0 = creator) and each member's pot-signing pubkey. The
  // config note commits only a hash over both, so the link is their sole carrier — every split
  // call takes them as calldata.
  members?: AztecAddress[]
  signerPubkeys?: PublicKey[]
  // Split flavor: members' tags in roster order. Display and XMTP routing only — receivers verify
  // every tag against the registry before trusting it.
  memberTags?: string[]
  // Roster flavors: the pot/group's display name. Never on chain and never authenticated — anyone
  // who can rewrite the fragment can rewrite it. Capped at 48 UTF-8 bytes by the codec.
  name?: string
  // The only public key a paylink can't derive from `secret`
  taggingPublicKey: PublicKey
  // Creator-only: the tagging secret behind `taggingPublicKey`.
  taggingSecret?: Fr
  // Sponsored creates only: the ECDH point behind the escrow note's `(creator -> escrow)` tag,
  // which is what lets a claimer find that note. See `computeEscrowTagSecret`.
  escrowTagSecret?: PublicKey
}

/** ClaimFPC sponsorship inputs for the `NO_FROM` paylink legs — see {@link ClaimSponsorContext}. */
export type PaylinkSponsorContext = ClaimSponsorContext

/** A master-secret-recovered escrow: everything `refundPaylink` needs, plus its claim status. */
export type RecoveredPaylink = {
  paylinkType: ContractName
  day: number
  n: number
  secret: Fr
  taggingSecret: Fr
  taggingPublicKey: PublicKey
  initHash: Fr
  address: AztecAddress
  txHash: TxHash
  claimed: boolean
}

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
   * Get deposit arguments for a paylink contract.
   *
   * The method name is retained for SDK compatibility; paylink instances are initializerless and
   * these values are passed as private calldata to `deposit`.
   * @param paylinkType - The type of paylink
   * @param args - The paylink deposit parameters
   * @returns Array of deposit arguments in the correct order
   */
  public getConstructorArgs(paylinkType: ContractName, args: PaylinkInitParams): FieldLike[] {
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
    // Both flavors assert sender is present (refund rights bind to it); pass it through
    // only when a live account is set so pure arg-shaping fails loudly, not with a crash.
    return processor.getConstructorArgs({ ...args, sender: this.sender?.getAddress() })
  }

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

    // A sponsored create leaves its escrow's token note tagged by the creator, so a link from that
    // path carries the point that finds it. Absent on self-tagged links, where the reconstructed
    // escrow is itself the tag sender.
    if (claimParams.escrowTagSecret) {
      await registerEscrowTagSecret({
        wallet: this.wallet,
        escrow: instance.address,
        secret: claimParams.escrowTagSecret,
      })
    }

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
    // Only the depositor holds the tagging secret — off the local paylink row, or re-derived from
    // their master secret and `initHash`. Rebuilding from `secret` + `taggingSecret` reproduces the
    // deposit's address and gives the spend the real master tagging secret key rather than a
    // placeholder derived from `secret`.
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

    // Email refunds take an explicit sender + authwit nonce (sponsorable treatment);
    // a self-refund on the fee-paying path authorizes itself, so the nonce is 0.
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
    // Paylink instances are initializerless, so initHash is always zero and only their key material
    // varies the deterministic address. The deposit values are ordinary private calldata.
    const depositArgs = this.getConstructorArgs(paylinkType, args)

    // `args.token` has two consumers that MUST agree
    assert(
      args.token.equals(this.tokenService.tokenAddress),
      `paylink token ${args.token.toString()} does not match the wallet's token ${this.tokenService.tokenAddress.toString()}`,
    )

    // Every paylink carries a separate tagging secret, so its address derives from a tagging key
    // independent of `secret`. The resulting `taggingPublicKey` rides the share link and is what
    // claim/refund use to reconstruct the address.
    assert(args.paylinkKeys || args.masterSecret, "masterSecret or paylinkKeys is required")
    const paylinkKeys =
      args.paylinkKeys ?? (await this.deriveDepositKeys(paylinkType, args.masterSecret!))

    const { instance, secret, artifact } = await this.getContractInstance(
      paylinkType,
      [],
      undefined,
      paylinkKeys,
    )

    await registerPaylinkContractWithKeys({
      wallet: this.wallet,
      instance,
      artifact,
      keyMaterial: paylinkKeys,
    })

    // create the auth witness for the token transfer inside deposit. Paylink's
    // `deposit` entrypoint calls `OxideToken::transfer(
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
    // `AssertedNote::create`. The outer call is the paylink's manual initializer;
    // the token's `_validate_from_private` authwit branch is satisfied by `authwit`.
    const depositInteraction = contract.methods.deposit!(...depositArgs)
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

  /**
   * Keys from `(masterSecret, day, n, flavor)` with `n` the first free slot today for this flavor,
   * so a wiped wallet re-derives them — and every escrow address — by scanning the nonce space.
   */
  private async deriveDepositKeys(
    paylinkType: ContractName,
    masterSecret: Fr,
  ): Promise<PaylinkDerivedKeyMaterial> {
    const artifact = await this.contractService.getArtifactForContract(paylinkType)
    const day = epochDay(Math.floor(Date.now() / 1000))
    for (let n = 0; n < MAX_PAYLINK_NONCES_PER_DAY; n++) {
      const keys = await deriveDeterministicPaylinkKeys(masterSecret, day, n, paylinkType)
      const instance = await getContractInstanceFromInstantiationParams(artifact, {
        salt: new Fr(0n),
        publicKeys: keys.publicKeys,
      })
      if (await this.escrowSlotTaken(instance)) continue
      return keys
    }
    throw new Error(`no free paylink nonce for day ${day} — daily creation cap reached`)
  }

  /**
   * Whether a candidate escrow address is already used: registered in this PXE (a create pending or
   * mined from this device) or initialized on chain (any device).
   * This is a race so assumption is two devices will not allocate the same slot at the same time.
   * If so ¯\_(ツ)_/¯.
   */
  private async escrowSlotTaken(instance: ContractInstanceWithAddress): Promise<boolean> {
    if (await this.wallet.pxe.getContractInstance(instance.address)) return true
    const initNullifier = await computeSiloedPrivateInitializationNullifier(
      instance.address,
      instance.initializationHash,
    )
    const [leaf] = await this.wallet.node.findLeavesIndexes("latest", MerkleTreeId.NULLIFIER_TREE, [
      initNullifier,
    ])
    return leaf?.data !== undefined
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
    // Retain the published SDK signature for callers migrating from initializer-backed paylinks.
    // The legacy shape only ever accepted an empty constructor argument list and `deposit` as the
    // initializer; both are now intentionally excluded from instance derivation.
    assert(constructorArgs.length === 0, "paylink instances do not accept constructor arguments")
    assert(
      initializerName === undefined || initializerName === "deposit",
      `unsupported legacy paylink initializer: ${initializerName}`,
    )
    const secret = paylinkKeys.secretKey

    const artifact = await this.contractService.getArtifactForContract(escrowtype)

    const instance = await getContractInstanceFromInstantiationParams(artifact, {
      salt: new Fr(0n),
      publicKeys: paylinkKeys.publicKeys,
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
   * Enumerate every escrow this creator made, from the master secret alone — no share link, no
   * local state. Each hit carries everything `refundPaylink` needs.
   * This is only planned to be called by recovery kit.
   */
  public async recoverPaylinks(
    masterSecret: Fr,
    opts?: {
      fromDay?: number
      toDay?: number
      paylinkTypes?: ContractName[]
      /** Keep only escrows with this claim status. Omit for both. */
      claimed?: boolean
    },
  ): Promise<RecoveredPaylink[]> {
    const fromDay = opts?.fromDay ?? PAYLINK_NONCE_EPOCH_DAY
    // +1: creation stamps the day from wall clock, so a fast clock can put an escrow a day ahead.
    const toDay = opts?.toDay ?? epochDay(Math.floor(Date.now() / 1000)) + 1
    const paylinkTypes = opts?.paylinkTypes ?? [
      DEFAULT_CONTRACTS.paylinkDirect,
      DEFAULT_CONTRACTS.paylinkEmail,
    ]

    const recovered: RecoveredPaylink[] = []
    for (const paylinkType of paylinkTypes) {
      const artifact = await this.contractService.getArtifactForContract(paylinkType)
      const hits = await scanPaylinkEscrows({
        node: this.wallet.node,
        artifact,
        flavor: paylinkType,
        masterSecret,
        fromDay,
        toDay,
      })
      for (const hit of hits) {
        // Claim status first — it decides whether the deposit-tx block read is worth doing.
        const claimed = await this.isPaylinkClaimed(
          paylinkType,
          hit.initHash,
          hit.keys.secretKey,
          hit.keys.taggingPublicKey,
        )
        if (opts?.claimed !== undefined && claimed !== opts.claimed) continue
        recovered.push({
          paylinkType,
          day: hit.day,
          n: hit.n,
          secret: hit.keys.secretKey,
          taggingSecret: hit.keys.taggingSecret,
          taggingPublicKey: hit.keys.taggingPublicKey,
          initHash: hit.initHash,
          address: hit.address,
          txHash: await findDepositTxHash(this.wallet.node, hit),
          claimed,
        })
      }
    }
    return recovered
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
   * ClaimFPC-sponsored, TEE-attested paylink creation (direct, or email-locked
   * when `email` is set). Mirrors `createPaylinkContract`'s key/instance setup,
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
      masterSecret: Fr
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
    const commitment = args.email
      ? await this.computeCommitmentHash(paylinkType, args.email.address)
      : undefined

    // Counterfactual initializerless escrow — fixed salt/deployer and zero initHash, so the link
    // fragment alone reconstructs the address. Deposit params are private calldata.
    const depositArgs = this.getConstructorArgs(paylinkType, {
      amount: args.amount,
      hash: commitment ?? 0n,
      token: args.token,
      from_claimable: args.from_claimable ?? 0n,
      until_claimable: args.until_claimable,
      ...(args.email
        ? { registry_address: args.email.registryAddress, vkey_hash: args.email.vkeyHash }
        : {}),
    })
    const artifact = await this.contractService.getArtifactForContract(paylinkType)
    const paylinkKeys = await this.deriveDepositKeys(paylinkType, args.masterSecret)
    const instance = await getContractInstanceFromInstantiationParams(artifact, {
      salt: new Fr(0n),
      publicKeys: paylinkKeys.publicKeys,
    })
    await registerPaylinkContractWithKeys({
      wallet: this.wallet,
      instance,
      artifact,
      keyMaterial: paylinkKeys,
    })
    // The escrow tags its own PaylinkNote (`with_sender(self.address)` in `deposit`); this is what
    // makes that tag scannable here. PXE skips it when the escrow is already a local account.
    await this.wallet.registerSender(instance.address)
    const escrow = Contract.at(instance.address, artifact, this.wallet)

    const token = await this.tokenService.getTokenContract()
    const fpcArtifact = await registerSponsorFpc(this.wallet, sponsor)

    // One passkey signature covers the funding-pull intent AND unlocks the session.
    const pull = token.methods.transfer!(
      user,
      instance.address,
      args.amount,
      emptyTransferMeta(),
      0,
    )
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
        policy: sponsor.policy,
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

    // The creator tags every note in this tx, including their own funding change note and the
    // refreshed ClaimFPC SubscriptionNote -- both of which their PXE must still find after a
    // reload, when the escrow is no longer one of its accounts. The escrow's token note rides the
    // same tag, so `escrowTagSecret` below is what carries it to a claimer.
    const sent = await this.wallet.sendTx(op.payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [user, ...op.sendOpts.additionalScopes],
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
      escrowTagSecret: await computeEscrowTagSecret({
        instance,
        keyMaterial: paylinkKeys,
        creator: user,
      }),
    }
  }

  /**
   * ClaimFPC-sponsored, TEE-attested paylink claim (direct, or email when
   * `options.zkProof` carries the claimer-bound zkJWT proof). The claim is
   * authorized BY the recipient (msg_sender is the FPC), so the escrow consumes
   * the recipient's authwit over the fresh-nonce'd claim intent. Returns the
   * claim tx hash.
   */
  public async claimSponsoredPaylink(
    claimParams: PaylinkParams,
    sponsor: PaylinkSponsorContext,
    options?: {
      operationId?: string
      /** Claimer-bound zkJWT proof (email flavor). Hex strings accepted — proof caches store hex. */
      zkProof?: {
        vkey: (FieldLike | string)[]
        proof: (FieldLike | string)[]
        public_inputs: string[]
      }
    },
  ): Promise<string> {
    const isEmail = claimParams.paylinkType === DEFAULT_CONTRACTS.paylinkEmail
    assert(
      claimParams.paylinkType === DEFAULT_CONTRACTS.paylinkDirect || isEmail,
      `sponsored claim supports direct and email paylinks, got ${claimParams.paylinkType}`,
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
    // The escrow's token note is tagged by whoever created the link, whom this PXE does not know;
    // the link's pre-shared point is the only route to it.
    if (claimParams.escrowTagSecret) {
      await registerEscrowTagSecret({
        wallet: this.wallet,
        escrow: instance.address,
        secret: claimParams.escrowTagSecret,
      })
    }
    const artifact = await this.contractService.getArtifactForContract(paylinkType)
    const escrow = Contract.at(instance.address, artifact, this.wallet)

    const token = await this.tokenService.getTokenContract()
    const fpcArtifact = await registerSponsorFpc(this.wallet, sponsor)

    let claimInteraction
    if (isEmail) {
      // Validated shape (field counts) via the flavor processor; the recipient slot
      // of the proof's public inputs must be the claiming account — the contract
      // verifies exactly that, so catch a mismatched proof here with a clear error.
      const { zkProof } = (await this.prepareClaimInputs(DEFAULT_CONTRACTS.paylinkEmail, {
        zkProof: options?.zkProof,
      } as ClaimInput)) as ZkProofClaimInput
      const [caller, emailHash, preEmailHash, audHash, iat, jwkId, hIss] =
        zkProof.public_inputs.map((hex: string) => Fr.fromHexString(hex))
      assert(
        caller!.equals(user.toField()),
        `zkJWT proof is bound to ${caller!.toString()}, not the claiming account`,
      )
      const toFr = (v: FieldLike | string) => (typeof v === "string" ? Fr.fromHexString(v) : v)
      claimInteraction = escrow.methods.claim!(
        zkProof.vkey.map(toFr),
        zkProof.proof.map(toFr),
        emailHash,
        preEmailHash,
        audHash,
        iat,
        jwkId,
        hIss,
        user,
        Fr.random(),
      )
    } else {
      claimInteraction = escrow.methods.claim!(user, Fr.random())
    }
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
        policy: sponsor.policy,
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
      additionalScopes: [user, ...op.sendOpts.additionalScopes],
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
    // are still msg_sender-gated and outside the sponsorship policy.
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
        policy: sponsor.policy,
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
      additionalScopes: [user, ...op.sendOpts.additionalScopes],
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

  // ─── Split links (shared pot): self-paid legs ────────────────────────────────
  //
  // Every call submits from the member's own account (the sponsored twins are below). Token
  // movement happens in exactly two shapes — a funding pull (sender → escrow, same as deposit)
  // and an escrow spend (escrow → member, same as claim/refund) — so `fund` reuses the deposit
  // staging and `claim_payout`/`refund` reuse the claim submit pipeline. `setup`/`distribute`
  // move no tokens and go out as plain sends. Payout authorization is off-chain: members sign
  // the proposal with their pot-signing key (`potSigning.ts`) and `distribute` carries the
  // signatures.

  /** The noir-side settle nullifier domain, mirrored. */
  private static readonly SPLIT_SETTLE_NULLIFIER_SEP = 4813n

  private splitRosterOf(params: PaylinkParams): {
    members: AztecAddress[]
    signerPubkeys: PublicKey[]
  } {
    assert(params.paylinkType === DEFAULT_CONTRACTS.paylinkSplit, "not a split link")
    assert(params.members?.length, "split link params carry no members")
    assert(
      params.signerPubkeys?.length === params.members.length,
      "split link params carry no signer pubkeys",
    )
    return { members: params.members, signerPubkeys: params.signerPubkeys }
  }

  /** The roster calldata every split entrypoint takes: padded members + pubkey coordinates. */
  private splitRosterArgs(params: PaylinkParams): [AztecAddress[], Fr[], Fr[]] {
    const { members, signerPubkeys } = this.splitRosterOf(params)
    const { x, y } = padSplitSignerPubkeys(signerPubkeys)
    return [padSplitMembers(members), x, y]
  }

  /** Shared validation for both create legs; returns the padded setup calldata. */
  private splitSetupArgs(args: {
    members: AztecAddress[]
    signerPubkeys: PublicKey[]
    threshold: number
    mode?: SplitPayoutMode
    token: AztecAddress
  }): {
    padded: AztecAddress[]
    pkX: Fr[]
    pkY: Fr[]
    memberCount: number
    modeCode: number
    threshold: number
  } {
    assert(
      args.token.equals(this.tokenService.tokenAddress),
      `split link token ${args.token.toString()} does not match the wallet's token`,
    )
    const padded = padSplitMembers(args.members)
    const memberCount = args.members.length
    assert(args.members[0]!.equals(this.sender.getAddress()), "the creator must be roster slot 0")
    assert(args.signerPubkeys.length === memberCount, "one signer pubkey per member required")
    const mode = args.mode ?? "multisig"
    assert(
      args.threshold >= 1 && args.threshold <= memberCount,
      "threshold must be between 1 and the member count",
    )
    assert(mode === "multisig" || args.threshold === 1, "creator-only pots use threshold 1")
    const { x, y } = padSplitSignerPubkeys(args.signerPubkeys)
    return {
      padded,
      pkX: x,
      pkY: y,
      memberCount,
      modeCode: SPLIT_MODE_CODES[mode],
      threshold: args.threshold,
    }
  }

  /** (wallet → escrow|member keys already registered) — dedupes the per-open tag registrations. */
  private static readonly registeredSplitTagSecrets = new WeakMap<object, Set<string>>()

  private async reconstructSplitContract(params: PaylinkParams) {
    const publicKeys = await reconstructPaylinkPublicKeys(params.secret, params.taggingPublicKey)
    const { contract, instance } = await this.reconstructPaylinkContract(
      DEFAULT_CONTRACTS.paylinkSplit,
      params.secret,
      params.initHash,
      publicKeys,
    )
    const paylinkKeys = { secretKey: params.secret, publicKeys }

    // A sponsored `fund` tags the escrow's token note (funder → escrow) — the batch sends
    // messages as the funder, and the oxide token doesn't override the note's sender. Other
    // members' PXEs scan the escrow's tags only for senders they know, so without these
    // registrations a member never discovers contributions they didn't make and `claim_payout`
    // can't spend them. The link carries everything needed: the escrow's viewing key plus the
    // roster. (Escrow → escrow self-tags are handshake-covered and need no registration.)
    let done = PaylinkService.registeredSplitTagSecrets.get(this.wallet)
    if (!done) {
      done = new Set()
      PaylinkService.registeredSplitTagSecrets.set(this.wallet, done)
    }
    for (const member of this.splitRosterOf(params).members) {
      const key = `${instance.address.toString()}|${member.toString()}`
      if (done.has(key)) continue
      await registerEscrowTagSecret({
        wallet: this.wallet,
        escrow: instance.address,
        secret: await computeEscrowTagSecret({
          instance,
          keyMaterial: paylinkKeys,
          creator: member,
        }),
      })
      done.add(key)
    }

    return { contract, instance, paylinkKeys }
  }

  /**
   * Create a split link: derive the per-link keys, register the counterfactual escrow, and
   * submit `setup`. Moves no funds — the creator seeds the pot with a follow-up
   * {@link fundSplitLink} call. Returns the reconstruction params for the share link
   * (the roster and signer pubkeys ride the link; on-chain only their hash exists). The sender is
   * the creator and must be roster slot 0.
   */
  public async createSplitLink(
    args: {
      members: AztecAddress[]
      signerPubkeys: PublicKey[]
      threshold: number
      mode?: SplitPayoutMode
      expiresAt: bigint
      token: AztecAddress
      paylinkKeys?: PaylinkKeyMaterial
      masterSecret?: Fr
    },
    options?: MethodOptions,
  ): Promise<PaylinkParams> {
    const paylinkType = DEFAULT_CONTRACTS.paylinkSplit
    assert(args.expiresAt > BigInt(Math.floor(Date.now() / 1000)), "expiry must be in the future")
    const setup = this.splitSetupArgs(args)

    assert(args.paylinkKeys || args.masterSecret, "masterSecret or paylinkKeys is required")
    const paylinkKeys =
      args.paylinkKeys ?? (await this.deriveDepositKeys(paylinkType, args.masterSecret!))
    const { instance, secret, artifact } = await this.getContractInstance(
      paylinkType,
      [],
      undefined,
      paylinkKeys,
    )
    await registerPaylinkContractWithKeys({
      wallet: this.wallet,
      instance,
      artifact,
      keyMaterial: paylinkKeys,
    })

    const contract = Contract.at(instance.address, artifact, this.wallet)
    const interaction = contract.methods.setup!(
      setup.padded,
      setup.pkX,
      setup.pkY,
      setup.memberCount,
      setup.modeCode,
      setup.threshold,
      args.expiresAt,
      args.token,
    )

    assertNotCancelled(options)

    const result = this.sendAndWait(
      async () => ({ interaction }),
      ({ txHash, receipt }) => ({ txHash, receipt }),
      {
        sendOptions: {
          ...options?.sendOptions,
          from: this.sender.getAddress(),
          additionalScopes: [instance.address],
          // Self-tag the config/pot notes (escrow → escrow) so any link holder discovers them
          // via the reconstructed escrow keystore account, mirroring deposit.
          sendMessagesAs: instance.address,
        },
        operationId: options?.operationId,
        kind: "paylink-create",
        confirmGate: options?.confirmGate,
        isCancelled: options?.isCancelled,
      },
    )
    result.txPromise.catch(() => {})
    const sent = await result.sentTx

    const taggingPublicKey =
      paylinkKeys.taggingPublicKey ??
      (paylinkKeys.taggingSecret !== undefined
        ? await derivePaylinkTaggingPublicKey(paylinkKeys.taggingSecret)
        : undefined)
    assert(taggingPublicKey, "split link key material lacks a tagging key")

    return {
      secret,
      initHash: instance.initializationHash,
      txHash: sent.txHash,
      paylinkType,
      amount: 0n,
      members: args.members,
      signerPubkeys: args.signerPubkeys,
      taggingPublicKey,
      taggingSecret: paylinkKeys.taggingSecret,
    }
  }

  /**
   * Contribute to the pot. Any member, any amount, any number of times. The funding pull
   * (sender → escrow inside `fund`) is the same staged token shape as a paylink deposit,
   * so it rides `prepareDepositSubmit` for the TEE capsules and authwit.
   */
  public async fundSplitLink(
    params: PaylinkParams,
    amount: bigint,
    options?: MethodOptions<{ resolveDepositSpendMetadata?: DepositSpendMetadataResolver }>,
  ) {
    assert(amount > 0n, "amount must be greater than 0")
    const roster = this.splitRosterArgs(params)
    const { contract, instance } = await this.reconstructSplitContract(params)

    // Fresh pull nonce per contribution — "any amount, any number of times" includes repeating the
    // same amount, and the pull authwit hash must differ each time. `authwit_nonce` stays 0: the
    // member's own account is the caller.
    const transferNonce = Fr.random()
    const authwit = await this.tokenService.constructTransferCallAuthwit(
      amount,
      this.sender.getAddress(),
      instance.address,
      transferNonce,
    )
    const fundInteraction = contract.methods.fund!(
      ...roster,
      this.sender.getAddress(),
      amount,
      0,
      transferNonce,
    )

    const { batchCall, sendOpts } = await prepareDepositSubmit({
      wallet: this.wallet,
      node: this.wallet.node,
      sender: this.sender.getAddress(),
      teeSigner: this.getTeeSigner(),
      tokenContract: await this.tokenService.getTokenContract(),
      depositInteraction: fundInteraction,
      paylinkInstance: instance,
      authwit,
      options: {
        ...options,
        kind: "paylink-create",
        resolveDepositSpendMetadata:
          options?.resolveDepositSpendMetadata ??
          (this.sender instanceof ObsidionAccount
            ? await this.sender.makeDepositSpendMetadataResolver()
            : undefined),
      },
    })

    assertNotCancelled(options)

    return this.sendAndWait(
      async () => ({ interaction: batchCall, sendOpts }),
      ({ txHash, receipt }) => ({ txHash, receipt }),
      {
        sendOptions: {
          from: this.sender.getAddress(),
          additionalScopes: [instance.address],
          sendMessagesAs: instance.address,
        },
        operationId: options?.operationId,
        kind: "paylink-create",
        confirmGate: options?.confirmGate,
        isCancelled: options?.isCancelled,
      },
    )
  }

  /** Pads a payout-amounts list to the contract's fixed width, validating its shape. */
  private padSplitAmounts(members: AztecAddress[], amounts: bigint[]): bigint[] {
    assert(amounts.length === members.length, "one amount per member required")
    const padded = [...amounts]
    while (padded.length < MAX_SPLIT_MEMBERS) padded.push(0n)
    return padded
  }

  /**
   * Execute the payout with the members' off-chain signatures over `amounts` (one per member,
   * roster order; see `signPotProposal`). Multisig pots need `threshold` of them, creator-only
   * pots the creator's. Consumes the pot terminally and mints per-member payout notes; members
   * pull theirs via {@link claimSplitPayout}.
   */
  public async distributeSplit(
    params: PaylinkParams,
    amounts: bigint[],
    signatures: PotMemberSignature[],
    options?: MethodOptions,
  ) {
    const { members } = this.splitRosterOf(params)
    const roster = this.splitRosterArgs(params)
    const paddedAmounts = this.padSplitAmounts(members, amounts)
    const { contract, instance } = await this.reconstructSplitContract(params)

    const interaction = contract.methods.distribute!(
      ...roster,
      this.sender.getAddress(),
      paddedAmounts,
      buildDistributeSignatures(members.length, signatures),
      0,
    )
    assertNotCancelled(options)
    return this.sendAndWait(
      async () => ({ interaction }),
      ({ txHash, receipt }) => ({ txHash, receipt }),
      {
        sendOptions: {
          ...options?.sendOptions,
          from: this.sender.getAddress(),
          additionalScopes: [instance.address],
          sendMessagesAs: instance.address,
        },
        operationId: options?.operationId,
        kind: options?.kind,
        confirmGate: options?.confirmGate,
        isCancelled: options?.isCancelled,
      },
    )
  }

  /** Pull the caller's decided payout share (escrow → member; claim-shaped escrow spend). */
  public async claimSplitPayout(params: PaylinkParams, options?: MethodOptions) {
    const roster = this.splitRosterArgs(params)
    const { contract, instance, paylinkKeys } = await this.reconstructSplitContract(params)

    const interaction = contract.methods.claim_payout!(...roster, this.sender.getAddress(), 0)
    return this.submitEscrowSpend(params, instance, paylinkKeys, interaction, options)
  }

  /**
   * Reclaim the caller's own contributions after expiry. Pops at most a batch of contribution
   * notes per tx — a member with many contributions calls again until it reverts with
   * "nothing to refund".
   */
  public async refundSplitLink(params: PaylinkParams, options?: MethodOptions) {
    const roster = this.splitRosterArgs(params)
    const { contract, instance, paylinkKeys } = await this.reconstructSplitContract(params)

    const interaction = contract.methods.refund!(...roster, this.sender.getAddress(), 0)
    return this.submitEscrowSpend(params, instance, paylinkKeys, interaction, options)
  }

  /**
   * Shared claim-pipeline submit for every escrow-spending split or group leg. `sendMessagesAs` is
   * the escrow on legs that pay someone other than the caller: the recipient's PXE scans the
   * escrow's tags, not the executor's, so a note tagged by the executor is invisible to them.
   */
  private async submitEscrowSpend(
    params: PaylinkParams,
    instance: ContractInstanceWithAddress,
    paylinkKeys: PaylinkKeyMaterial,
    interaction: ContractFunctionInteraction,
    options?: MethodOptions,
    sendMessagesAs?: AztecAddress,
  ) {
    assertNotCancelled(options)
    const submitContext = this.buildClaimSubmitContext({
      paylinkInstance: instance,
      paylinkKeys,
      depositTxHash: new TxHash(Fr.fromString(params.txHash)),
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
      sendOptions: sendMessagesAs ? { ...sendOptions, sendMessagesAs } : sendOptions,
      profile: options?.profile,
      operationId: options?.operationId,
      kind: options?.kind,
      isCancelled: options?.isCancelled,
    })
  }

  // ── ClaimFPC-sponsored split legs ────────────────────────────────────────────
  // Same NO_FROM batch shape as the direct/email sponsored legs. Every leg carries the member's
  // FPC-caller authwit over the escrow call: the `#[authorize_once]` entrypoints consume it, and
  // `setup` (no authwit check) carries it anyway because the account's `authorize_intents`
  // initializes an immutable note per intent-set hash — an empty set hashes the same every time,
  // so a second empty-intent batch from one account collides on that note's initialization
  // nullifier. The escrow address makes the setup intent unique. `fund` additionally carries the
  // escrow-caller authwit for the token pull, exactly like a sponsored deposit.

  /** Sponsored `setup` — creates the escrow gaslessly and returns the share-link params. */
  public async createSponsoredSplitLink(
    args: {
      members: AztecAddress[]
      signerPubkeys: PublicKey[]
      threshold: number
      mode?: SplitPayoutMode
      expiresAt: bigint
      token: AztecAddress
      masterSecret: Fr
    },
    sponsor: PaylinkSponsorContext,
    options?: { operationId?: string },
  ): Promise<PaylinkParams> {
    const paylinkType = DEFAULT_CONTRACTS.paylinkSplit
    const setup = this.splitSetupArgs(args)

    const artifact = await this.contractService.getArtifactForContract(paylinkType)
    const paylinkKeys = await this.deriveDepositKeys(paylinkType, args.masterSecret)
    const instance = await getContractInstanceFromInstantiationParams(artifact, {
      salt: new Fr(0n),
      publicKeys: paylinkKeys.publicKeys,
    })
    await registerPaylinkContractWithKeys({
      wallet: this.wallet,
      instance,
      artifact,
      keyMaterial: paylinkKeys,
    })
    await this.wallet.registerSender(instance.address)
    const escrow = Contract.at(instance.address, artifact, this.wallet)

    const txHash = await this.sendSponsoredEscrowBatch({
      sponsor,
      instance,
      interaction: escrow.methods.setup!(
        setup.padded,
        setup.pkX,
        setup.pkY,
        setup.memberCount,
        setup.modeCode,
        setup.threshold,
        args.expiresAt,
        args.token,
      ),
      kind: "paylink-create",
      operationId: options?.operationId,
    })

    return {
      secret: paylinkKeys.secretKey,
      initHash: instance.initializationHash,
      txHash,
      paylinkType,
      amount: 0n,
      members: args.members,
      signerPubkeys: args.signerPubkeys,
      taggingPublicKey: paylinkKeys.taggingPublicKey,
      taggingSecret: paylinkKeys.taggingSecret,
    }
  }

  /** Sponsored `fund` — the member's contribution, pulled via the escrow-caller authwit. */
  public async fundSponsoredSplitLink(
    params: PaylinkParams,
    amount: bigint,
    sponsor: PaylinkSponsorContext,
    options?: { operationId?: string },
  ): Promise<string> {
    assert(amount > 0n, "amount must be greater than 0")
    const roster = this.splitRosterArgs(params)
    const { contract, instance } = await this.reconstructSplitContract(params)
    const user = this.asObsidionAccount().getAddress()
    const transferNonce = Fr.random()
    return this.sendSponsoredEscrowBatch({
      sponsor,
      instance,
      interaction: contract.methods.fund!(...roster, user, amount, Fr.random(), transferNonce),
      pullAmount: amount,
      pullNonce: transferNonce,
      kind: "paylink-create",
      operationId: options?.operationId,
    })
  }

  /** Sponsored `distribute` — executes the payout on the members' off-chain signatures. */
  public async distributeSponsoredSplit(
    params: PaylinkParams,
    amounts: bigint[],
    signatures: PotMemberSignature[],
    sponsor: PaylinkSponsorContext,
    options?: { operationId?: string },
  ): Promise<string> {
    const { members } = this.splitRosterOf(params)
    const roster = this.splitRosterArgs(params)
    const { contract, instance } = await this.reconstructSplitContract(params)
    const user = this.asObsidionAccount().getAddress()
    return this.sendSponsoredEscrowBatch({
      sponsor,
      instance,
      interaction: contract.methods.distribute!(
        ...roster,
        user,
        this.padSplitAmounts(members, amounts),
        buildDistributeSignatures(members.length, signatures),
        Fr.random(),
      ),
      kind: "send",
      operationId: options?.operationId,
    })
  }

  /** Sponsored `claim_payout` — pulls the member's decided share from the escrow. */
  public async claimSponsoredSplitPayout(
    params: PaylinkParams,
    sponsor: PaylinkSponsorContext,
    options?: { operationId?: string },
  ): Promise<string> {
    const roster = this.splitRosterArgs(params)
    const { contract, instance, paylinkKeys } = await this.reconstructSplitContract(params)
    const user = this.asObsidionAccount().getAddress()
    return this.sendSponsoredEscrowBatch({
      sponsor,
      instance,
      interaction: contract.methods.claim_payout!(...roster, user, Fr.random()),
      escrowSpendTxHash: TxHash.fromString(params.txHash),
      escrowSpendKeys: paylinkKeys,
      kind: "paylink-claim",
      operationId: options?.operationId,
    })
  }

  /** Sponsored post-expiry `refund` — reclaims the member's own contributions. */
  public async refundSponsoredSplitLink(
    params: PaylinkParams,
    sponsor: PaylinkSponsorContext,
    options?: { operationId?: string },
  ): Promise<string> {
    const roster = this.splitRosterArgs(params)
    const { contract, instance, paylinkKeys } = await this.reconstructSplitContract(params)
    const user = this.asObsidionAccount().getAddress()
    return this.sendSponsoredEscrowBatch({
      sponsor,
      instance,
      interaction: contract.methods.refund!(...roster, user, Fr.random()),
      escrowSpendTxHash: TxHash.fromString(params.txHash),
      escrowSpendKeys: paylinkKeys,
      kind: "paylink-refund",
      operationId: options?.operationId,
    })
  }

  /**
   * The shared NO_FROM ClaimFPC batch for one split-or-group escrow call. Intent set: always the member's
   * authwit over the call itself (caller = the FPC; the `#[authorize_once]` entrypoints consume
   * it, `setup` carries it purely to keep the intent-set hash unique — see the section comment),
   * plus the escrow-caller token-pull authwit for `fund`. Token-moving legs are TEE-attested,
   * with spend metadata routed by leg: the account's own resolvers for a funding pull, the
   * paylink-flavored resolver for an escrow-outward spend. Note-only legs are a plain batch.
   */
  private async sendSponsoredEscrowBatch(args: {
    sponsor: PaylinkSponsorContext
    instance: ContractInstanceWithAddress
    interaction: ContractFunctionInteraction
    pullAmount?: bigint
    /** The `transfer_nonce` the fund interaction carries; the pull intent must hash over it. */
    pullNonce?: Fr
    escrowSpendTxHash?: TxHash
    escrowSpendKeys?: PaylinkKeyMaterial
    /** Tag this batch's notes as the escrow — required on any leg paying someone other than the
     * caller, since only the escrow's tags are shared with every roster member. */
    messagesFromEscrow?: boolean
    kind: "paylink-create" | "paylink-claim" | "paylink-refund" | "send"
    operationId?: string
  }): Promise<string> {
    const messageSender = args.messagesFromEscrow ? args.instance.address : undefined
    const account = this.asObsidionAccount()
    const user = account.getAddress()
    const { chainId, version } = await chainInfoFields(this.wallet)
    const token = await this.tokenService.getTokenContract()
    const fpcArtifact = await registerSponsorFpc(this.wallet, args.sponsor)

    const intentHashes: Fr[] = [
      await computeAuthWitMessageHash(
        { caller: args.sponsor.fpcAddress, action: args.interaction },
        { chainId, version },
      ),
    ]
    if (args.pullAmount !== undefined) {
      assert(args.pullNonce !== undefined, "pullAmount requires pullNonce")
      const pull = token.methods.transfer!(
        user,
        args.instance.address,
        args.pullAmount,
        emptyTransferMeta(),
        args.pullNonce,
      )
      intentHashes.push(
        await computeAuthWitMessageHash(
          { caller: args.instance.address, action: pull },
          { chainId, version },
        ),
      )
    }
    const combinedWitness = await account
      .getAuthProvider()
      .createAuthWit(await computeIntentsOnlySignatureHash(intentHashes))

    const accountCall = await buildAccountBatchCall(
      this.wallet,
      this.contractService,
      user,
      intentHashes,
      args.sponsor.subscribe?.setupPubkey,
    )

    // Note-only legs (setup, distribute) move no tokens, so there is nothing for the TEE
    // to attest — they ride the plain ClaimFPC batch. The TEE wrap below is for the legs whose
    // token accounting the TEE must sign: the funding pull and the escrow-outward spends.
    const teeAttested = args.pullAmount !== undefined || args.escrowSpendTxHash !== undefined
    if (!teeAttested) {
      const outerCall = (await args.interaction.request()).calls[0]!
      const common = {
        fpcAddress: args.sponsor.fpcAddress,
        fpcArtifact,
        policy: args.sponsor.policy,
        user,
        innerCalls: [accountCall.call, outerCall],
        classWitnesses: [accountCall.classWitness, await contractClassWitness(args.instance)],
        intentHashes,
        combinedAuthWitness: combinedWitness,
      }
      const claim = args.sponsor.subscribe?.claim
      const payload = claim
        ? await buildClaimSubscribePayload({ ...common, claim })
        : await buildClaimSponsorPayload(common)
      const sent = await this.wallet.sendTx(payload, {
        from: NO_FROM,
        sendMessagesAs: messageSender ?? user,
        additionalScopes: [user, args.instance.address],
        fee: claimFpcSponsoredFee(args.sponsor.policy, common.innerCalls),
        operationId: args.operationId,
        kind: args.kind,
      })
      const txHash = (
        sent as { receipt?: { txHash?: { toString(): string } } }
      ).receipt?.txHash?.toString()
      if (!txHash) throw new Error("sponsored escrow call returned no tx hash")
      return txHash
    }

    const op = await buildSponsoredTeeOperation(
      {
        wallet: this.wallet,
        node: this.wallet.node as never,
        operationId: args.operationId,
        benchmarkFlow: args.kind === "send" ? "send" : args.kind,
      },
      {
        fpcAddress: args.sponsor.fpcAddress,
        fpcArtifact,
        policy: args.sponsor.policy,
        user,
        tokenContract: token,
        signer: this.getTeeSigner(),
        operations: [
          {
            kind: "outerCall",
            interaction: args.interaction,
            additionalScopes: [args.instance.address],
          },
        ],
        buildOperationCall,
        resolveSpendMetadata:
          args.escrowSpendTxHash && args.escrowSpendKeys
            ? makePaylinkSpendMetadataResolver(
                args.instance,
                args.escrowSpendTxHash,
                args.escrowSpendKeys,
              )
            : await account.makeSpendMetadataResolver(),
        ...(args.pullAmount !== undefined
          ? { resolveDepositSpendMetadata: await account.makeDepositSpendMetadataResolver() }
          : {}),
        operationClassWitnesses: [await contractClassWitness(args.instance)],
        accountCall,
        intentHashes,
        combinedAuthWitness: combinedWitness,
        claim: args.sponsor.subscribe?.claim,
      },
    )

    const sent = await this.wallet.sendTx(op.payload, {
      from: NO_FROM,
      sendMessagesAs: messageSender ?? user,
      additionalScopes: [user, ...op.sendOpts.additionalScopes],
      finalize: op.sendOpts.finalize,
      fee: op.sendOpts.fee,
      operationId: args.operationId,
      kind: args.kind,
    })
    const txHash = (
      sent as { receipt?: { txHash?: { toString(): string } } }
    ).receipt?.txHash?.toString()
    if (!txHash) throw new Error("sponsored escrow call returned no tx hash")
    return txHash
  }

  /**
   * Assemble the on-chain view of a split link: config, settled flag, pot total, and the
   * contribution/payout ledgers, via the escrow's utility views and the settle-nullifier probe.
   * Payout signatures are off-chain (XMTP-gossiped) and are not part of this view.
   */
  public async getSplitLinkStatus(
    params: PaylinkParams,
    account: Account = this.sender,
  ): Promise<SplitLinkStatus> {
    const { contract } = await this.reconstructSplitContract(params)
    const from = account.getAddress()
    const scopes = { from, additionalScopes: [contract.address] }

    // Settle probe mirrors the contract's Poseidon2([SETTLE_SEP, address], 2) inner nullifier.
    const innerSettle = new Fr(
      poseidon2Hash([PaylinkService.SPLIT_SETTLE_NULLIFIER_SEP, contract.address.toBigInt()]),
    )
    const siloedSettle = await siloNullifier(contract.address, innerSettle)
    const [settleLeaf] = await this.wallet.node.findLeavesIndexes(
      "latest",
      MerkleTreeId.NULLIFIER_TREE,
      [siloedSettle],
    )
    const settled = settleLeaf?.data !== undefined

    const configSim = await contract.methods.sync_config!().simulate(scopes)
    const config = configSim.result as { data: bigint; token_address: { toString(): string } }
    const data = BigInt(config.data)
    const expiresAt = data & 0xffffffffffffffffn
    const memberCount = Number((data >> 64n) & 0xffn)
    const threshold = Number((data >> 72n) & 0xffn)
    const mode = splitModeFromCode(Number((data >> 80n) & 0xffn))

    const potTotal = settled
      ? 0n
      : BigInt((await contract.methods.pot_total!().simulate(scopes)).result as bigint)

    const readPaged = async (method: string, paged: boolean) => {
      const rows: { memberIndex: number; value: bigint }[] = []
      for (let page = 0; ; page++) {
        const sim = await contract.methods[method]!(...(paged ? [page] : [])).simulate(scopes)
        const [indices, values, limitReached] = sim.result as [bigint[], bigint[], boolean]
        // Zero-value rows are padding: contributions/payouts always carry amount > 0.
        for (let i = 0; i < values.length; i++) {
          const value = values[i]
          const index = indices[i]
          if (value !== undefined && index !== undefined && BigInt(value) !== 0n) {
            rows.push({ memberIndex: Number(index), value: BigInt(value) })
          }
        }
        if (!paged || !limitReached) return rows
      }
    }

    const contributions = (await readPaged("view_contributions", true)).map((r) => ({
      memberIndex: r.memberIndex,
      amount: r.value,
    }))
    const pendingPayouts = settled
      ? (await readPaged("view_payouts", false)).map((r) => ({
          memberIndex: r.memberIndex,
          amount: r.value,
        }))
      : []

    return {
      memberCount,
      mode,
      threshold,
      expiresAt,
      tokenAddress: config.token_address.toString(),
      settled,
      potTotal,
      contributions,
      pendingPayouts,
    }
  }

  // ─── Group links (long-running shared balance) ───────────────────────────────
  //
  // The escrow's token balance is the truth — a group keeps no pot note — so contributions never
  // serialize against each other or against payouts. A payout transfers straight out of the escrow
  // to each recipient, authorized off-chain by member signatures over a salted proposal, and
  // executes at most once (the proposal nullifier). `close` is the same call with `is_close`, which
  // rides inside the signed proposal hash so a payout approval can never close the group.
  //
  // Closing bars contributions and nothing else. Payouts keep working until the balance is drained,
  // so a close whose legs left a residual is recoverable: the members pay the remainder out
  // afterwards.

  /** The noir-side group terminal-nullifier domain, mirrored. */
  private static readonly GROUP_TERMINAL_NULLIFIER_SEP = 4817n

  private groupRosterOf(params: PaylinkParams): {
    members: AztecAddress[]
    signerPubkeys: PublicKey[]
  } {
    assert(params.paylinkType === DEFAULT_CONTRACTS.paylinkGroup, "not a group link")
    assert(params.members?.length, "group link params carry no members")
    assert(
      params.signerPubkeys?.length === params.members.length,
      "group link params carry no signer pubkeys",
    )
    return { members: params.members, signerPubkeys: params.signerPubkeys }
  }

  /** The roster calldata every group entrypoint takes: padded members + pubkey coordinates. */
  private groupRosterArgs(params: PaylinkParams): [AztecAddress[], Fr[], Fr[]] {
    const { members, signerPubkeys } = this.groupRosterOf(params)
    const { x, y } = padSplitSignerPubkeys(signerPubkeys)
    return [padSplitMembers(members), x, y]
  }

  /** Shared validation for both create legs; returns the padded setup calldata. */
  private groupSetupArgs(args: {
    members: AztecAddress[]
    signerPubkeys: PublicKey[]
    threshold: number
    mode?: GroupPayoutMode
    token: AztecAddress
  }): {
    padded: AztecAddress[]
    pkX: Fr[]
    pkY: Fr[]
    memberCount: number
    modeCode: number
    threshold: number
  } {
    assert(
      args.token.equals(this.tokenService.tokenAddress),
      `group link token ${args.token.toString()} does not match the wallet's token`,
    )
    const padded = padSplitMembers(args.members)
    const memberCount = args.members.length
    assert(args.members[0]!.equals(this.sender.getAddress()), "the creator must be roster slot 0")
    assert(args.signerPubkeys.length === memberCount, "one signer pubkey per member required")
    const mode = args.mode ?? "multisig"
    assert(
      args.threshold >= 1 && args.threshold <= memberCount,
      "threshold must be between 1 and the member count",
    )
    assert(mode === "multisig" || args.threshold === 1, "creator-only groups use threshold 1")
    const { x, y } = padSplitSignerPubkeys(args.signerPubkeys)
    return {
      padded,
      pkX: x,
      pkY: y,
      memberCount,
      modeCode: SPLIT_MODE_CODES[mode],
      threshold: args.threshold,
    }
  }

  private async reconstructGroupContract(params: PaylinkParams) {
    const publicKeys = await reconstructPaylinkPublicKeys(params.secret, params.taggingPublicKey)
    const { contract, instance } = await this.reconstructPaylinkContract(
      DEFAULT_CONTRACTS.paylinkGroup,
      params.secret,
      params.initHash,
      publicKeys,
    )
    const paylinkKeys = { secretKey: params.secret, publicKeys }

    // The escrow's token notes are tagged (contributor -> escrow) and (escrow -> recipient), so a
    // member's PXE only sees the ones it produced unless it registers every roster member's escrow
    // tag secret. Without them a payout cannot spend another member's contribution and a recipient
    // never discovers what they were paid. Same reconstruction as the pot's.
    let done = PaylinkService.registeredSplitTagSecrets.get(this.wallet)
    if (!done) {
      done = new Set()
      PaylinkService.registeredSplitTagSecrets.set(this.wallet, done)
    }
    for (const member of this.groupRosterOf(params).members) {
      const key = `${instance.address.toString()}|${member.toString()}`
      if (done.has(key)) continue
      await registerEscrowTagSecret({
        wallet: this.wallet,
        escrow: instance.address,
        secret: await computeEscrowTagSecret({
          instance,
          keyMaterial: paylinkKeys,
          creator: member,
        }),
      })
      done.add(key)
    }

    return { contract, instance, paylinkKeys }
  }

  /**
   * Create a group: derive the per-link keys, register the counterfactual escrow, and submit
   * `setup`. Moves no funds — the creator seeds the balance with a follow-up
   * {@link contributeGroup} call. The sender is the creator and must be roster slot 0.
   */
  public async createGroup(
    args: {
      members: AztecAddress[]
      signerPubkeys: PublicKey[]
      memberTags?: string[]
      name?: string
      threshold: number
      mode?: GroupPayoutMode
      token: AztecAddress
      paylinkKeys?: PaylinkKeyMaterial
      masterSecret?: Fr
    },
    options?: MethodOptions,
  ): Promise<PaylinkParams> {
    const paylinkType = DEFAULT_CONTRACTS.paylinkGroup
    const setup = this.groupSetupArgs(args)

    assert(args.paylinkKeys || args.masterSecret, "masterSecret or paylinkKeys is required")
    const paylinkKeys =
      args.paylinkKeys ?? (await this.deriveDepositKeys(paylinkType, args.masterSecret!))
    const { instance, secret, artifact } = await this.getContractInstance(
      paylinkType,
      [],
      undefined,
      paylinkKeys,
    )
    await registerPaylinkContractWithKeys({
      wallet: this.wallet,
      instance,
      artifact,
      keyMaterial: paylinkKeys,
    })

    const contract = Contract.at(instance.address, artifact, this.wallet)
    const interaction = contract.methods.setup!(
      setup.padded,
      setup.pkX,
      setup.pkY,
      setup.memberCount,
      setup.modeCode,
      setup.threshold,
      args.token,
    )

    assertNotCancelled(options)

    const result = this.sendAndWait(
      async () => ({ interaction }),
      ({ txHash, receipt }) => ({ txHash, receipt }),
      {
        sendOptions: {
          ...options?.sendOptions,
          from: this.sender.getAddress(),
          additionalScopes: [instance.address],
          // Self-tag the config note (escrow → escrow) so any link holder discovers it via the
          // reconstructed escrow keystore account, mirroring deposit.
          sendMessagesAs: instance.address,
        },
        operationId: options?.operationId,
        kind: "paylink-create",
        confirmGate: options?.confirmGate,
        isCancelled: options?.isCancelled,
      },
    )
    result.txPromise.catch(() => {})
    const sent = await result.sentTx

    const taggingPublicKey =
      paylinkKeys.taggingPublicKey ??
      (paylinkKeys.taggingSecret !== undefined
        ? await derivePaylinkTaggingPublicKey(paylinkKeys.taggingSecret)
        : undefined)
    assert(taggingPublicKey, "group link key material lacks a tagging key")

    return {
      secret,
      initHash: instance.initializationHash,
      txHash: sent.txHash,
      paylinkType,
      amount: 0n,
      members: args.members,
      signerPubkeys: args.signerPubkeys,
      memberTags: args.memberTags,
      name: args.name,
      taggingPublicKey,
      taggingSecret: paylinkKeys.taggingSecret,
    }
  }

  /**
   * Contribute to the group. Any member, any amount, any number of times. The funding pull
   * (sender → escrow inside `contribute`) is the same staged token shape as a paylink deposit.
   */
  public async contributeGroup(
    params: PaylinkParams,
    amount: bigint,
    options?: MethodOptions<{ resolveDepositSpendMetadata?: DepositSpendMetadataResolver }>,
  ) {
    assert(amount > 0n, "amount must be greater than 0")
    const roster = this.groupRosterArgs(params)
    const { contract, instance } = await this.reconstructGroupContract(params)

    // Fresh pull nonce per contribution: repeating the same amount must work, and the pull's
    // authwit hash has to differ each time. `authwit_nonce` stays 0 — the member's own account is
    // the caller.
    const transferNonce = Fr.random()
    const authwit = await this.tokenService.constructTransferCallAuthwit(
      amount,
      this.sender.getAddress(),
      instance.address,
      transferNonce,
    )
    const contributeInteraction = contract.methods.contribute!(
      ...roster,
      this.sender.getAddress(),
      amount,
      0,
      transferNonce,
    )

    const { batchCall, sendOpts } = await prepareDepositSubmit({
      wallet: this.wallet,
      node: this.wallet.node,
      sender: this.sender.getAddress(),
      teeSigner: this.getTeeSigner(),
      tokenContract: await this.tokenService.getTokenContract(),
      depositInteraction: contributeInteraction,
      paylinkInstance: instance,
      authwit,
      options: {
        ...options,
        kind: "paylink-create",
        resolveDepositSpendMetadata:
          options?.resolveDepositSpendMetadata ??
          (this.sender instanceof ObsidionAccount
            ? await this.sender.makeDepositSpendMetadataResolver()
            : undefined),
      },
    })

    assertNotCancelled(options)

    return this.sendAndWait(
      async () => ({ interaction: batchCall, sendOpts }),
      ({ txHash, receipt }) => ({ txHash, receipt }),
      {
        sendOptions: {
          from: this.sender.getAddress(),
          additionalScopes: [instance.address],
          sendMessagesAs: instance.address,
        },
        operationId: options?.operationId,
        kind: "paylink-create",
        confirmGate: options?.confirmGate,
        isCancelled: options?.isCancelled,
      },
    )
  }

  /** The `payout` calldata shared by the payout and close legs. */
  private groupPayoutArgs(
    params: PaylinkParams,
    payout: GroupPayout,
    signatures: GroupSignature[],
    close: boolean,
  ): [number[], bigint[], Fr, boolean, Fr[][]] {
    assert(
      (payout.close ?? false) === close,
      close ? "closeGroup needs a payout marked close" : "use closeGroup for a closing proposal",
    )
    // A close may drain nothing — an emptied group still has to be able to stop taking money.
    assertGroupPayoutLegs(payout)
    const { members } = this.groupRosterOf(params)
    const legs = padGroupPayoutLegs(payout)
    for (const recipient of payout.recipients) {
      assert(recipient < members.length, `recipient slot ${recipient} is outside the roster`)
    }
    return [
      legs.recipients,
      legs.amounts,
      parseGroupSalt(payout.salt),
      close,
      buildDistributeSignatures(members.length, signatures),
    ]
  }

  /**
   * Execute a payout with the members' off-chain signatures over the proposal (see
   * `signGroupProposal`). Multisig groups need `threshold` of them, creator-only groups the
   * creator's. Transfers straight to each recipient and records one ledger note per leg.
   */
  public async executeGroupPayout(
    params: PaylinkParams,
    payout: GroupPayout,
    signatures: GroupSignature[],
    options?: MethodOptions,
  ) {
    return this.submitGroupPayout(params, payout, signatures, false, options)
  }

  /**
   * Shared submit for both payout legs. A leg-bearing payout spends the escrow's token notes, so it
   * rides the claim pipeline; a zero-leg close moves nothing, so there are no escrow effects to
   * resolve spend metadata over and it goes out as a plain send, like `setup`.
   */
  private async submitGroupPayout(
    params: PaylinkParams,
    payout: GroupPayout,
    signatures: GroupSignature[],
    close: boolean,
    options?: MethodOptions,
  ) {
    const roster = this.groupRosterArgs(params)
    const { contract, instance, paylinkKeys } = await this.reconstructGroupContract(params)
    const interaction = contract.methods.payout!(
      ...roster,
      this.sender.getAddress(),
      ...this.groupPayoutArgs(params, payout, signatures, close),
      0,
    )
    if (payout.recipients.length > 0) {
      return this.submitEscrowSpend(
        params,
        instance,
        paylinkKeys,
        interaction,
        options,
        instance.address,
      )
    }
    assertNotCancelled(options)
    return this.sendAndWait(
      async () => ({ interaction }),
      ({ txHash, receipt }) => ({ txHash, receipt }),
      {
        sendOptions: {
          ...options?.sendOptions,
          from: this.sender.getAddress(),
          additionalScopes: [instance.address],
          sendMessagesAs: instance.address,
        },
        operationId: options?.operationId,
        kind: options?.kind,
        confirmGate: options?.confirmGate,
        isCancelled: options?.isCancelled,
      },
    )
  }

  /**
   * Close the group: a payout that also emits the terminal nullifier, after which `contribute`
   * reverts. Payouts are NOT barred — a close that leaves a residual is paid out with an ordinary
   * {@link executeGroupPayout}, which is what keeps an under-draining close from stranding funds.
   */
  public async closeGroup(
    params: PaylinkParams,
    payout: GroupPayout,
    signatures: GroupSignature[],
    options?: MethodOptions,
  ) {
    return this.submitGroupPayout(params, payout, signatures, true, options)
  }

  // ── ClaimFPC-sponsored group legs ────────────────────────────────────────────
  // Same NO_FROM batch shape as the split legs, including the rule that every batch carries the
  // escrow-call intent — `setup` has no authwit check but an EMPTY intent set collides on the
  // account's once-per-set initialization nullifier, so the escrow address is what keeps a
  // creator's second group from failing.

  /** Sponsored `setup` — creates the group escrow gaslessly and returns the share-link params. */
  public async createSponsoredGroup(
    args: {
      members: AztecAddress[]
      signerPubkeys: PublicKey[]
      memberTags?: string[]
      name?: string
      threshold: number
      mode?: GroupPayoutMode
      token: AztecAddress
      masterSecret: Fr
    },
    sponsor: PaylinkSponsorContext,
    options?: { operationId?: string },
  ): Promise<PaylinkParams> {
    const paylinkType = DEFAULT_CONTRACTS.paylinkGroup
    const setup = this.groupSetupArgs(args)

    const artifact = await this.contractService.getArtifactForContract(paylinkType)
    const paylinkKeys = await this.deriveDepositKeys(paylinkType, args.masterSecret)
    const instance = await getContractInstanceFromInstantiationParams(artifact, {
      salt: new Fr(0n),
      publicKeys: paylinkKeys.publicKeys,
    })
    await registerPaylinkContractWithKeys({
      wallet: this.wallet,
      instance,
      artifact,
      keyMaterial: paylinkKeys,
    })
    await this.wallet.registerSender(instance.address)
    const escrow = Contract.at(instance.address, artifact, this.wallet)

    const txHash = await this.sendSponsoredEscrowBatch({
      sponsor,
      instance,
      interaction: escrow.methods.setup!(
        setup.padded,
        setup.pkX,
        setup.pkY,
        setup.memberCount,
        setup.modeCode,
        setup.threshold,
        args.token,
      ),
      kind: "paylink-create",
      operationId: options?.operationId,
    })

    return {
      secret: paylinkKeys.secretKey,
      initHash: instance.initializationHash,
      txHash,
      paylinkType,
      amount: 0n,
      members: args.members,
      signerPubkeys: args.signerPubkeys,
      memberTags: args.memberTags,
      name: args.name,
      taggingPublicKey: paylinkKeys.taggingPublicKey,
      taggingSecret: paylinkKeys.taggingSecret,
    }
  }

  /** Sponsored `contribute` — the member's contribution, pulled via the escrow-caller authwit. */
  public async contributeSponsoredGroup(
    params: PaylinkParams,
    amount: bigint,
    sponsor: PaylinkSponsorContext,
    options?: { operationId?: string },
  ): Promise<string> {
    assert(amount > 0n, "amount must be greater than 0")
    const roster = this.groupRosterArgs(params)
    const { contract, instance } = await this.reconstructGroupContract(params)
    const user = this.asObsidionAccount().getAddress()
    const transferNonce = Fr.random()
    return this.sendSponsoredEscrowBatch({
      sponsor,
      instance,
      interaction: contract.methods.contribute!(
        ...roster,
        user,
        amount,
        Fr.random(),
        transferNonce,
      ),
      pullAmount: amount,
      pullNonce: transferNonce,
      kind: "paylink-create",
      operationId: options?.operationId,
    })
  }

  /** Sponsored `payout`. */
  public async executeSponsoredGroupPayout(
    params: PaylinkParams,
    payout: GroupPayout,
    signatures: GroupSignature[],
    sponsor: PaylinkSponsorContext,
    options?: { operationId?: string },
  ): Promise<string> {
    return this.sendSponsoredGroupPayout(params, payout, signatures, sponsor, false, options)
  }

  /** Sponsored `close`. Bars contributions only; later payouts still drain a residual. */
  public async closeSponsoredGroup(
    params: PaylinkParams,
    payout: GroupPayout,
    signatures: GroupSignature[],
    sponsor: PaylinkSponsorContext,
    options?: { operationId?: string },
  ): Promise<string> {
    return this.sendSponsoredGroupPayout(params, payout, signatures, sponsor, true, options)
  }

  private async sendSponsoredGroupPayout(
    params: PaylinkParams,
    payout: GroupPayout,
    signatures: GroupSignature[],
    sponsor: PaylinkSponsorContext,
    close: boolean,
    options?: { operationId?: string },
  ): Promise<string> {
    const roster = this.groupRosterArgs(params)
    const { contract, instance, paylinkKeys } = await this.reconstructGroupContract(params)
    const user = this.asObsidionAccount().getAddress()
    // A zero-leg close is note-only: nothing for the TEE to attest, and no escrow effects to
    // resolve spend metadata over.
    const spendsEscrow = payout.recipients.length > 0
    return this.sendSponsoredEscrowBatch({
      sponsor,
      instance,
      interaction: contract.methods.payout!(
        ...roster,
        user,
        ...this.groupPayoutArgs(params, payout, signatures, close),
        Fr.random(),
      ),
      ...(spendsEscrow
        ? { escrowSpendTxHash: TxHash.fromString(params.txHash), escrowSpendKeys: paylinkKeys }
        : {}),
      messagesFromEscrow: true,
      kind: "send",
      operationId: options?.operationId,
    })
  }

  /**
   * Assemble the on-chain view of a group: config, closed flag, the escrow's token balance, and
   * the contribution/payout ledgers. Running totals are derived from the ledgers off-chain;
   * payout signatures are XMTP-gossiped and are not part of this view.
   *
   * `closed` means the group takes no further contributions, not that it is finished — a non-zero
   * `balance` alongside it is a residual the members can still pay out.
   */
  public async getGroupStatus(
    params: PaylinkParams,
    account: Account = this.sender,
  ): Promise<GroupStatus> {
    const { contract } = await this.reconstructGroupContract(params)
    const from = account.getAddress()
    const scopes = { from, additionalScopes: [contract.address] }

    // Mirrors the contract's terminal nullifier at its close tag (proposal hash zero).
    const innerClose = new Fr(
      poseidon2Hash([PaylinkService.GROUP_TERMINAL_NULLIFIER_SEP, contract.address.toBigInt(), 0n]),
    )
    const siloedClose = await siloNullifier(contract.address, innerClose)
    const [closeLeaf] = await this.wallet.node.findLeavesIndexes(
      "latest",
      MerkleTreeId.NULLIFIER_TREE,
      [siloedClose],
    )
    const closed = closeLeaf?.data !== undefined

    const configSim = await contract.methods.sync_config!().simulate(scopes)
    const config = configSim.result as { data: bigint; token_address: { toString(): string } }
    const data = BigInt(config.data)
    const memberCount = Number((data >> 64n) & 0xffn)
    const threshold = Number((data >> 72n) & 0xffn)
    const mode = splitModeFromCode(Number((data >> 80n) & 0xffn))

    // A group keeps no running total: the escrow's token balance is it. Read straight off the
    // token — a utility hop from the escrow needs a PXE `authorizeUtilityCall` hook the wallet
    // does not configure.
    const tokenContract = await this.tokenService.getTokenContract()
    const balance = BigInt(
      (
        await tokenContract.methods.balance_of!(contract.address).simulate({
          from,
          additionalScopes: [contract.address],
        })
      ).result as bigint,
    )

    const contributions: GroupContribution[] = []
    for (let page = 0; ; page++) {
      const sim = await contract.methods.view_contributions!(page).simulate(scopes)
      const [indices, amounts, more] = sim.result as [bigint[], bigint[], boolean]
      for (let i = 0; i < amounts.length; i++) {
        const amount = amounts[i]
        const index = indices[i]
        // Zero-amount rows are padding: a contribution always carries amount > 0.
        if (amount !== undefined && index !== undefined && BigInt(amount) !== 0n) {
          contributions.push({ memberIndex: Number(index), amount: BigInt(amount) })
        }
      }
      if (!more) break
    }

    const payouts: GroupPayoutRecord[] = []
    for (let page = 0; ; page++) {
      const sim = await contract.methods.view_payouts!(page).simulate(scopes)
      const [indices, amounts, proposals, more] = sim.result as [
        bigint[],
        bigint[],
        bigint[],
        boolean,
      ]
      for (let i = 0; i < amounts.length; i++) {
        const amount = amounts[i]
        const index = indices[i]
        const proposal = proposals[i]
        if (amount !== undefined && index !== undefined && BigInt(amount) !== 0n) {
          payouts.push({
            memberIndex: Number(index),
            amount: BigInt(amount),
            proposalHash: new Fr(BigInt(proposal ?? 0n)).toString(),
          })
        }
      }
      if (!more) break
    }

    return {
      memberCount,
      mode,
      threshold,
      tokenAddress: config.token_address.toString(),
      closed,
      balance,
      contributions,
      payouts,
    }
  }
}
