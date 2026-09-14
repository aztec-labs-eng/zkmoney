// This is an MVP for a service that will be used for all the repeatable
// boilerplate code for all the different paylink types

import { Account, NO_FROM } from "@aztec/aztec.js/account"
import { computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { ObsidionAccount } from "../obsidion/alpha/account/ObsidionAccount.js"
import {
  buildSponsoredTeeOperation,
  type SponsoredTeeOperationArgs,
} from "./sponsoredTeeOperation.js"
import {
  type ClaimSponsorContext,
  authorizeSponsoredBatch,
  buildAccountBatchCall,
  chainInfoFields,
  contractClassWitness,
  registerSponsorFpc,
  giftVoucherInteraction,
  linkChainInfo,
} from "./claimSponsor.js"
import { buildOperationCall } from "./paylink/paylinkClaimSubmit.js"
import { paylinkL1ClaimArgs, type PaylinkL1Proof } from "./paylink/paylinkL1Claim.js"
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
import { emptyTransferMeta } from "@obsidion/core/constants"
import { OxideTokenContract, type Transfer as TransferEvent } from "@obsidion/contracts"
import {
  buildTransferMetaForSend,
  decodeTransferMeta,
  fieldLikeToFr,
  type TransferMeta,
} from "./transferMeta.js"
import type { ScannedTransferEvent } from "./transferEventSource.js"
import {
  ContractInstanceWithAddress,
  getContractInstanceFromInstantiationParams,
} from "@aztec/stdlib/contract"
import { Fr } from "@aztec/aztec.js/fields"
import { type PublicKey } from "@aztec/stdlib/keys"
import type { EthAddress } from "@aztec/aztec.js/addresses"
import { TxReceipt } from "@aztec/aztec.js/tx"
import { Contract, ContractBase, type ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import { TxEffect, TxHash } from "@aztec/stdlib/tx"
import assert from "assert"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { computeSiloedPrivateInitializationNullifier, siloNullifier } from "@aztec/stdlib/hash"
import { epochDay } from "../utils/helper.js"
import { MerkleTreeId } from "@aztec/stdlib/trees"
import { PaylinkProcessorFactory } from "./paylink/PaylinkProcessorFactory.js"
import type { DepositArg } from "./paylink/processors/BasePaylinkProcessor.js"
import {
  MAX_SPLIT_MEMBERS,
  padSplitMembers,
  SPLIT_MODE_CODES,
  splitModeFromCode,
} from "./paylink/processors/SplitPaylinkProcessor.js"
import {
  buildDistributeSignatures,
  padSplitSignerPubkeys,
  type PotMemberSignature,
} from "./paylink/potSigning.js"
import type { SplitLinkStatus, SplitPayoutMode } from "@obsidion/core/types"
import {
  CommitmentInput,
  ClaimInput,
  type ClaimService,
  type ClaimSubmitContext,
  type ZkProofClaimInput,
  PaylinkWindow,
} from "./paylink/types.js"
import { preparePaylinkClaimSubmit } from "./paylink/paylinkClaimSubmit.js"
import {
  assertLinkChain,
  assertLinkClass,
  encodePaylinkInline,
  decodePaylinkInline,
} from "./paylink/paylinkInlineCodec.js"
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
  deriveDeterministicPaylinkKeys,
  derivePaylinkKeys,
  findPaylinkKeysForDay,
  MAX_PAYLINK_NONCES_PER_DAY,
  type PaylinkKeyMaterial,
} from "./paylink/paylinkKeys.js"
import { buildPaylinkNoteView, type PaylinkNoteView } from "./paylink/paylinkNoteData.js"
import {
  findDepositTxHash,
  findEscrowDepositTx,
  PAYLINK_NONCE_EPOCH_DAY,
  scanPaylinkEscrows,
} from "./paylink/paylinkRecovery.js"

export type { PaylinkNoteView } from "./paylink/paylinkNoteData.js"

// Paylink claim-link domain. Prod default; override per environment via the
// PAYLINK_DOMAIN env var (e.g. https://claim.staging.zk.money for staging), mirroring the
// backend's ALLOWED_PAYLINK_DOMAINS env pattern.
const DOMAIN = process.env.PAYLINK_DOMAIN ?? "https://paylink.zk.money"

/** Client-side mirror of the contract's `assert_windows`, so a bad window fails before proving. */
export function assertPaylinkWindow(window: PaylinkWindow): void {
  const { fromClaimable, untilClaimable, refundableUntil } = window
  assert(typeof fromClaimable === "bigint", "fromClaimable must be a bigint")
  assert(fromClaimable >= 0n, "fromClaimable must be non-negative")
  assert(typeof untilClaimable === "bigint", "untilClaimable must be a bigint")
  assert(untilClaimable >= 0n, "untilClaimable must be non-negative")
  assert(untilClaimable > fromClaimable, "untilClaimable must be greater than fromClaimable")
  assert(typeof refundableUntil === "bigint", "refundableUntil must be a bigint")
  assert(refundableUntil >= 0n, "refundableUntil must be non-negative")
  assert(refundableUntil <= untilClaimable, "refundableUntil must not exceed untilClaimable")
}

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
  // Claim window plus the end of the creator refund window; see PaylinkWindow.
  window: PaylinkWindow
  // There may be occassions where the is a paylink where there is not an asssoicated registry
  // contract that is needed to verify some of the data in the proof provided by the claimer.
  registry_address?: AztecAddress
  // Bring-your-own key material, bypassing derivation. Wins over `masterSecret`. No production
  // caller sets this; tests use it to exercise claimer-side reconstruction with pre-known keys.
  paylinkKeys?: PaylinkKeyMaterial
  masterSecret?: Fr
  // Sender-asserted lanes of the funding transfer's `Transfer.meta`, read by the link holder off the
  // escrow's event (`readDepositMeta`). Memo ≤ PAYLINK_MEMO_MAX_BYTES UTF-8, truncated.
  memo?: string
  senderTag?: string
  // Plaintext lock email (email flavor): announced in the funding transfer's meta so a resync
  // rebuilds the link's display hint. The contract only ever sees `hash`.
  email?: string
}

// These should match the contract name type

/**
 * What a share link carries. Every escrow key but fallback derives from `secret`; the funding tx,
 * amount, lock email and commitment are read from chain once the escrow is in a PXE
 * (`resolveLink`).
 */
export type PaylinkParams = {
  secret: Fr
  paylinkType: string
  // Split flavor: the member roster (slot 0 = creator) and each member's pot-signing pubkey. The
  // config note commits only a hash over both, so the link is their sole carrier — every split
  // call takes them as calldata.
  members?: AztecAddress[]
  signerPubkeys?: PublicKey[]
  // Split flavor: members' tags in roster order. Display and XMTP routing only — receivers verify
  // every tag against the registry before trusting it.
  memberTags?: string[]
  // Roster flavors: the pot's display name. Never on chain and never authenticated — anyone
  // who can rewrite the fragment can rewrite it. Capped at 48 UTF-8 bytes by the codec.
  name?: string
  /** `fbpkMHash` of the creator's fallback key: the escrow address depends on it, its secret stays creator-only. */
  fallbackKeyHash: Fr
  /** The escrow's contract class. A build that carries another class derives another address. */
  classId: Fr
  /** L1 chain id of the rollup the escrow was funded on; testnet and mainnet links never mix. */
  chainId: number
  /** Version of that rollup; two deployments on one L1 chain never mix either. */
  rollupVersion: number
  /**
   * ECDH point behind the escrow note's `(creator -> escrow)` tag, which is what lets a claimer find
   * that note. See `computeEscrowTagSecret`.
   */
  escrowTagSecret?: PublicKey
}

/** What a create hands back: the link plus the creator-side material its row stores. */
export type CreatedPaylinkParams = PaylinkParams & {
  /** The migration factor behind `fallbackKeyHash`; never in the link. */
  fallbackSecret: Fr
  /** The funding tx. Absent on a link minted before its deposit was submitted. */
  txHash?: string
}

/** A link whose deposit has landed: what `createPaylinkContract` / `createSponsoredPaylink` return. */
export type SettledPaylinkParams = CreatedPaylinkParams & { txHash: string }

/** A link rebuilt from its funding transfer: settled, plus what the transfer said about it. */
export type RecoveredPaylinkParams = SettledPaylinkParams & {
  paylinkType: ContractName
  amount: bigint
  email?: string
}

/** What chain says about a link's escrow, read with the link's keys. */
export type ResolvedPaylink = {
  note: PaylinkNoteView
  /** The funding tx; undefined until the deposit is mined. */
  txHash?: string
  /** Plaintext lock email (email flavor), off the funding transfer's created lane. */
  email?: string
  /** The claim commitment the note binds (email flavor); zero on a direct link. */
  commitment: Fr
  /** The creator's memo, off the funding transfer. */
  memo?: string
}

/** ClaimFPC sponsorship inputs for the `NO_FROM` paylink legs — see {@link ClaimSponsorContext}. */
export type PaylinkSponsorContext = ClaimSponsorContext

/**
 * Where a `claim_to_l1` burns to and what it pays. `l1Recipient` is opaque to the escrow, so a
 * swap-on-withdraw passes the counterfactual `SwapEscrow` from `planSwapOnWithdraw` here; see
 * {@link PaylinkService.claimSponsoredPaylinkToL1} for the broadcast half.
 */
export type ClaimToL1Args = {
  l1Recipient: EthAddress
  /** Deducted from the L1 payout by the portal; the token rejects `tips > amount`. */
  processorTip: bigint
  proverTip: bigint
  /** Email flavor only: zkJWT proof whose `caller` slot is `l1Recipient`. Hex strings accepted. */
  zkProof?: {
    vkey: (FieldLike | string)[]
    proof: (FieldLike | string)[]
    public_inputs: string[]
  }
}
/** What `readDepositMeta` returns: the creator (`from`) and the decoded + raw funding meta. */
export type DepositMeta = TransferMeta & { from: string; meta: Fr[] }

/** A master-secret-recovered escrow: everything `refundPaylink` needs, plus its claim status. */
export type RecoveredPaylink = CreatedPaylinkParams & {
  paylinkType: ContractName
  day: number
  n: number
  address: AztecAddress
  txHash: string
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
    depositTxHash?: TxHash
    feePaymentMethod?: FeePaymentMethod
    transferMeta?: Fr[]
  }): ClaimSubmitContext {
    return {
      tokenService: this.tokenService,
      teeSigner: this.getTeeSigner(),
      paylinkInstance: args.paylinkInstance,
      paylinkKeys: args.paylinkKeys,
      depositTxHash: args.depositTxHash,
      feePaymentMethod: args.feePaymentMethod,
      transferMeta: args.transferMeta,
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
  public getConstructorArgs(
    paylinkType: ContractName,
    args: PaylinkInitParams,
    meta: Fr[] = this.depositMeta(paylinkType, args),
  ): DepositArg[] {    // TODO: we can probs do the same here for the other paylink types to make it cleaner.
    // with the paylink type as a key
    // Validate input parameters
    assert(typeof args.amount === "bigint", "amount must be a bigint")
    assert(args.amount > 0n, "amount must be greater than 0")
    assert(args.hash !== undefined && args.hash !== null, "hash must be provided")
    assert(args.token !== undefined && args.token !== null, "token must be provided")
    assertPaylinkWindow(args.window)

    const processor = PaylinkProcessorFactory.create(paylinkType)
    // Both flavors assert sender is present (refund rights bind to it); pass it through
    // only when a live account is set so pure arg-shaping fails loudly, not with a crash.
    return processor.getConstructorArgs({
      ...args,
      sender: this.sender?.getAddress(),
      meta,
    })
  }

  /**
   * The funding transfer's `Transfer.meta`: the creator's memo and tag for the link holder, and the
   * created lane for the creator's own resync (`recoverPaylinkFromTransfer`). A link holder can read
   * the escrow's copy, so the lane carries only what the link gives them anyway: the escrow secret,
   * the fallback key's hash, the creation day and the lock email. The fallback secret stays with the
   * creator, who re-derives it from the master secret and the day. Keys without a `(day, n)` nonce
   * (bring-your-own) announce no link, since no master secret could re-derive them. The deposit
   * calldata and the sender's pull authwit must hash the same fields, so both derive it from here.
   */
  public depositMeta(
    paylinkType: ContractName,
    args: Pick<PaylinkInitParams, "memo" | "senderTag" | "email" | "paylinkKeys">,
  ): Fr[] {
    const keys = args.paylinkKeys
    return buildTransferMetaForSend({
      memo: args.memo,
      senderTag: args.senderTag,
      ...(keys?.nonce
        ? {
            paylinkCreated: {
              flavor: paylinkType === DEFAULT_CONTRACTS.paylinkEmail ? "email" : "direct",
              day: keys.nonce.day,
              secret: keys.secretKey,
              fallbackKeyHash: keys.fallbackKeyHash,
              email: args.email,
            },
          }
        : {}),
    })
  }

  /**
   * The link a funding transfer announces, or null. Creator-side: the sender's own Transfer copy
   * is what a resync reads. The lane's secret and fallback key must derive the escrow the transfer
   * funded, and one of the lane's day's nonce slots under this master secret must derive that same
   * secret and key. So a stray or forged lane never yields a link, and only the creator gets the
   * fallback secret back; an escrow of a retired class derives a different address and is left to
   * the migration path.
   */
  public async recoverPaylinkFromTransfer(
    event: ScannedTransferEvent,
    masterSecret: Fr,
  ): Promise<RecoveredPaylinkParams | null> {
    const lane = event.paylinkCreated
    if (!lane) return null
    const paylinkType =
      lane.flavor === "email" ? DEFAULT_CONTRACTS.paylinkEmail : DEFAULT_CONTRACTS.paylinkDirect
    const artifact = await this.contractService.getArtifactForContract(paylinkType)
    const announced = await derivePaylinkKeys({
      secretKey: lane.secret,
      fallbackKeyHash: lane.fallbackKeyHash,
    })
    const instance = await getContractInstanceFromInstantiationParams(artifact, {
      salt: new Fr(0n),
      publicKeys: announced.publicKeys,
    })
    if (!instance.address.equals(AztecAddress.fromStringUnsafe(event.to))) return null
    const keys = await findPaylinkKeysForDay(masterSecret, lane.day, lane.secret, paylinkType)
    if (!keys?.fallbackKeyHash.equals(lane.fallbackKeyHash)) return null
    return {
      ...(await this.linkParams(paylinkType, instance, keys)),
      paylinkType,
      txHash: event.txHash,
      amount: BigInt(event.amount),
      email: lane.email,
    }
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
   * await paylinkService.claimPaylink("paylinkEmail", parsedLink, emailJwtProof)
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
    const {
      contract: contractInstance,
      instance,
      keys: paylinkKeys,
      depositTxHash,
    } = await this.reconstructPaylinkContract(claimParams)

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
      depositTxHash,
      feePaymentMethod: options?.sendOptions?.fee?.paymentMethod,
      transferMeta: await this.payoutMeta(claimParams),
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

  /**
   * Fee-paying `claim_to_l1`: burns the escrow straight to an Ethereum address (or a swap escrow —
   * see {@link ClaimToL1Args}) through the same `outerCall` TEE pipeline as `claimPaylink`. The
   * burn publishes the recipient and amount, so the claim is visible to anyone holding the link.
   */
  public async claimPaylinkToL1(
    claimParams: PaylinkParams,
    args: ClaimToL1Args,
    options?: MethodOptions,
  ): Promise<{
    txPromise: Promise<{ txHash: string; receipt: TxReceipt }>
    txHash: Promise<string>
  }> {
    const paylinkType = claimParams.paylinkType as ContractName
    const {
      contract: escrow,
      instance,
      keys,
      depositTxHash,
    } = await this.reconstructPaylinkContract(claimParams)
    assertNotCancelled(options)

    const interaction = await this.buildClaimToL1Interaction(escrow, paylinkType, args)
    const submitContext = this.buildClaimSubmitContext({
      paylinkInstance: instance,
      paylinkKeys: keys,
      depositTxHash,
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
      isCancelled: options?.isCancelled,
    })
  }

  /** `claim_to_l1` for either flavor. Email binds the proof's `caller` slot to the L1 recipient. */
  private async buildClaimToL1Interaction(
    escrow: Contract,
    paylinkType: ContractName,
    args: ClaimToL1Args,
  ): Promise<ContractFunctionInteraction> {
    if (paylinkType === DEFAULT_CONTRACTS.paylinkDirect) {
      return escrow.methods.claim_to_l1!(args.l1Recipient, args.processorTip, args.proverTip)
    }
    assert(
      paylinkType === DEFAULT_CONTRACTS.paylinkEmail,
      `claim_to_l1 supports direct and email paylinks, got ${paylinkType}`,
    )
    const { zkProof } = (await this.prepareClaimInputs(DEFAULT_CONTRACTS.paylinkEmail, {
      zkProof: args.zkProof,
    } as ClaimInput)) as ZkProofClaimInput
    const [caller, emailHash, preEmailHash, audHash, iat, jwkId, hIss] = zkProof.public_inputs.map(
      (hex: string) => Fr.fromHexString(hex),
    )
    assert(
      caller!.equals(args.l1Recipient.toField()),
      `zkJWT proof is bound to ${caller!.toString()}, not the L1 recipient`,
    )
    const toFr = (v: FieldLike | string) => (typeof v === "string" ? Fr.fromHexString(v) : v)
    return escrow.methods.claim_to_l1!(
      zkProof.vkey.map(toFr),
      zkProof.proof.map(toFr),
      emailHash,
      preEmailHash,
      audHash,
      iat,
      jwkId,
      hIss,
      args.l1Recipient,
      args.processorTip,
      args.proverTip,
    )
  }

  /**
   * The link's escrow in this PXE: keys derived from the secret, the instance they address, its
   * tag source and its funding tx. Refuses a link made against another class or chain. Idempotent.
   */
  public async reconstructPaylinkContract(params: PaylinkParams): Promise<{
    contract: ContractBase
    instance: ContractInstanceWithAddress
    keys: PaylinkKeyMaterial
    /** Undefined until the deposit is mined; the spend then anchors on the note's creation tx. */
    depositTxHash?: TxHash
  }> {
    const paylinkType = params.paylinkType as ContractName
    const artifact = await this.contractService.getArtifactForContract(paylinkType)
    const keys = await derivePaylinkKeys({
      secretKey: params.secret,
      fallbackKeyHash: params.fallbackKeyHash,
    })
    const instance = await getContractInstanceFromInstantiationParams(artifact, {
      salt: new Fr(0n),
      publicKeys: keys.publicKeys,
    })
    assertLinkClass(params, instance)
    assertLinkChain(params, await linkChainInfo(this.wallet))

    await registerPaylinkContractWithKeys({ wallet: this.wallet, instance, artifact, keyMaterial: keys })
    // The escrow tags its own PaylinkNote (`with_sender(self.address)` in `deposit`); this is what
    // makes that tag scannable here. PXE skips it when the escrow is already a local account.
    await this.wallet.registerSender(instance.address)
    // The escrow's token note is tagged by whoever created the link, whom this PXE does not know;
    // the link's pre-shared point is the only route to it.
    if (params.escrowTagSecret) {
      await registerEscrowTagSecret({
        wallet: this.wallet,
        escrow: instance.address,
        secret: params.escrowTagSecret,
      })
    }
    const contract = Contract.at(instance.address, artifact, this.wallet)
    const deposit = await findEscrowDepositTx(this.wallet.node, instance)
    return { contract, instance, keys, depositTxHash: deposit?.txHash }
  }


  /** The link a create or a recovery hands out for this escrow. */
  private async linkParams(
    paylinkType: ContractName,
    instance: ContractInstanceWithAddress,
    keys: PaylinkKeyMaterial,
  ): Promise<CreatedPaylinkParams> {
    assert(keys.fallbackSecret, "paylink key material lacks the creator's fallback secret")
    return {
      secret: keys.secretKey,
      paylinkType,
      fallbackKeyHash: keys.fallbackKeyHash,
      classId: instance.currentContractClassId,
      ...(await linkChainInfo(this.wallet)),
      escrowTagSecret: await computeEscrowTagSecret({
        instance,
        keyMaterial: keys,
        creator: this.sender.getAddress(),
      }),
      fallbackSecret: keys.fallbackSecret,
    }
  }

  /**
   * Refund a paylink. The contract gates on time from its anchor block: valid
   * until `refundable_until`, and again once the claim window has expired.
   * Both flavours mint a destination note back to the depositor via the oxide-token
   * `transfer(paylink, depositor, amount)` invoked inside
   * `execute_refund`.
   *
   * Dispatch shares the `outerCall` preparation pipeline with claim — the
   * inner-amount asserts run on-chain via the consumed note's amount, so
   * no `amount` parameter is needed at the TS layer.
   */
  public async refundPaylink(params: PaylinkParams, options?: MethodOptions<{ memo?: string }>) {
    const {
      contract: contractInstance,
      instance,
      keys: paylinkKeys,
      depositTxHash,
    } = await this.reconstructPaylinkContract(params)

    // Pre-leaf cancel gate. PaylinkService is both router AND leaf for
    // refund (no per-flavor service). Same gate semantics as `claimPaylink`:
    // throw the MARKED AbortError so the hook catch routes the
    // terminalize through the hook-owned path.
    assertNotCancelled(options)

    // Both flavors take an explicit sender + authwit nonce (sponsorable treatment);
    // a self-refund on the fee-paying path authorizes itself, so the nonce is 0.
    // The refund pays the creator back; its meta is their own memo, off the local row.
    const meta = buildTransferMetaForSend({ memo: options?.memo })
    const interaction = contractInstance.methods.refund!(this.sender.getAddress(), 0, meta)

    const submitContext = this.buildClaimSubmitContext({
      paylinkInstance: instance,
      paylinkKeys,
      depositTxHash,
      feePaymentMethod: options?.sendOptions?.fee?.paymentMethod,
      transferMeta: meta,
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
    // `args.token` has two consumers that MUST agree
    assert(
      args.token.equals(this.tokenService.tokenAddress),
      `paylink token ${args.token.toString()} does not match the wallet's token ${this.tokenService.tokenAddress.toString()}`,
    )

    assert(args.paylinkKeys || args.masterSecret, "masterSecret or paylinkKeys is required")
    const paylinkKeys =
      args.paylinkKeys ?? (await this.deriveDepositKeys(paylinkType, args.masterSecret!))

    const { instance, artifact } = await this.getContractInstance(
      paylinkType,
      [],
      undefined,
      paylinkKeys,
    )

    // Paylink instances are initializerless, so initHash is always zero and only their key material
    // varies the deterministic address. The deposit values are ordinary private calldata.
    const meta = this.depositMeta(paylinkType, { ...args, paylinkKeys })
    const depositArgs = this.getConstructorArgs(paylinkType, args, meta)

    await registerPaylinkContractWithKeys({
      wallet: this.wallet,
      instance,
      artifact,
      keyMaterial: paylinkKeys,
    })

    // create the auth witness for the token transfer inside deposit. Paylink's
    // `deposit` entrypoint calls `OxideToken::transfer(
    // sender, paylink, amount, meta)`. Inside the token, `_validate_from_private`
    // sees `from = sender ≠ msg_sender = paylink`, so it falls through to the
    // authwit branch — this witness is what satisfies it.
    const authwit = await this.tokenService.constructTransferCallAuthwit(
      args.amount,
      this.sender.getAddress(),
      instance.address,
      meta,
    )

    const contract = Contract.at(instance.address, artifact, this.wallet)

    // Paylink deposit nullifies sender notes via the inner
    // `transfer(sender, paylink, amount)` call inside the
    // oxide token. `prepareDepositSubmit` wraps `buildTeeOperation` with a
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
          // The creator tags every note in this tx (the default sender), so their own change note
          // and Transfer copy stay discoverable on a fresh device. The escrow's token note rides
          // the same tag; `escrowTagSecret` below is what carries it to a claimer.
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

    const paylinkParams: SettledPaylinkParams = {
      ...(await this.linkParams(paylinkType, instance, paylinkKeys)),
      txHash: sent.txHash,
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
  ): Promise<PaylinkKeyMaterial> {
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

    this.assertEscrowClass(escrowtype, instance)

    return { instance, secret, artifact }
  }

  /**
   * Hold a derived escrow instance to the class the deployment states. The instance class comes
   * from the bundled artifact, so this compares what the served config states against what this
   * binary compiles. `getConfiguredClassId` throws when the document omits the entry — a profile
   * cannot skip the check by leaving it out; only a local-ledger service (the deploy tooling,
   * which states no class ids) skips.
   * Every path that derives an escrow instance to fund must call this. A creation path that skips
   * it can fund a counterfactual address of the old class after the deployment rolls, and the link
   * carries no class id — so a recipient on a current build reconstructs a different address and
   * the funds are unreachable.
   */
  private assertEscrowClass(escrowtype: ContractName, instance: { currentContractClassId: Fr }) {
    const servedClassId = this.contractService.getConfiguredClassId(escrowtype)
    if (!servedClassId) return
    const actualClassId = instance.currentContractClassId.toString()
    assert(
      actualClassId.toLowerCase() === servedClassId.toLowerCase(),
      `Unexpected class ID for ${escrowtype}: got ${actualClassId}, expected ${servedClassId}`,
    )
  }

  /** The escrow a link addresses under this build's artifact. Nothing touches the PXE. */
  public async getContractAddress(params: PaylinkParams): Promise<AztecAddress> {
    const artifact = await this.contractService.getArtifactForContract(
      params.paylinkType as ContractName,
    )
    const keys = await derivePaylinkKeys({
      secretKey: params.secret,
      fallbackKeyHash: params.fallbackKeyHash,
    })
    const instance = await getContractInstanceFromInstantiationParams(artifact, {
      salt: new Fr(0n),
      publicKeys: keys.publicKeys,
    })
    assertLinkClass(params, instance)
    return instance.address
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

  public async isPaylinkClaimed(params: PaylinkParams): Promise<boolean> {
    assertLinkChain(params, await linkChainInfo(this.wallet))
    const contractAddress = await this.getContractAddress(params)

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
        const params = await this.linkParams(paylinkType, hit.instance, hit.keys)
        // Claim status first — it decides whether the deposit-tx block read is worth doing.
        const claimed = await this.isPaylinkClaimed(params)
        if (opts?.claimed !== undefined && claimed !== opts.claimed) continue
        recovered.push({
          ...params,
          paylinkType,
          day: hit.day,
          n: hit.n,
          address: hit.address,
          txHash: (await findDepositTxHash(this.wallet.node, hit)).toString(),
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
    params: PaylinkParams,
    account: Account = this.sender,
  ): Promise<PaylinkNoteView> {
    const { contract } = await this.reconstructPaylinkContract(params)
    return this.readEscrowNote(contract, account)
  }

  private async readEscrowNote(
    contract: ContractBase,
    account: Account = this.sender,
  ): Promise<PaylinkNoteView> {
    if (!contract.methods.sync_note) {
      throw new Error(`Contract ${contract.address.toString()} does not expose sync_note()`)
    }
    // Visitors have no account. ZERO is only a placeholder, not a valid note-discovery scope.
    const from = account.getAddress()
    const sim = await contract.methods.sync_note!().simulate({
      from: from.equals(AztecAddress.ZERO) ? NO_FROM : from,
      additionalScopes: [contract.address],
    })
    return buildPaylinkNoteView(sim.result)
  }

  /**
   * Everything chain says about a link: the escrow note (amount, windows, commitment) and the
   * funding transfer's lane (email, memo). The transfer read is fail-open: a note without its
   * transfer still resolves, email-less.
   */
  public async resolveLink(
    params: PaylinkParams,
    account: Account = this.sender,
  ): Promise<ResolvedPaylink> {
    const { contract, instance, depositTxHash } = await this.reconstructPaylinkContract(params)
    const note = await this.readEscrowNote(contract, account)
    const deposit = await this.readDepositMetaOf(instance, depositTxHash).catch(() => undefined)
    return {
      note,
      txHash: depositTxHash?.toString(),
      email: deposit?.paylinkCreated?.email,
      commitment: note.hash,
      memo: deposit?.memo,
    }
  }

  /**
   * The funding transfer's `Transfer` event, addressed to the escrow and decrypted with the link's
   * keys. Its `meta` is the creator's memo / tag and the created lane; `from` is the creator, so a
   * reader can verify the tag the way the transfer scanner does. The deposit tx, when already
   * known, narrows the read; otherwise the escrow's first incoming transfer is it. Undefined until
   * the event is visible.
   */
  public async readDepositMeta(params: PaylinkParams): Promise<DepositMeta | undefined> {
    const { instance, depositTxHash } = await this.reconstructPaylinkContract(params)
    return this.readDepositMetaOf(instance, depositTxHash)
  }

  private async readDepositMetaOf(
    instance: ContractInstanceWithAddress,
    txHash: TxHash | undefined,
  ): Promise<DepositMeta | undefined> {
    const events = await this.wallet.getPrivateEvents<TransferEvent>(
      OxideTokenContract.events.Transfer,
      {
        ...(txHash ? { txHash } : {}),
        contractAddress: this.tokenService.tokenAddress,
        scopes: [instance.address],
      },
    )
    const hit = events.find(({ event }) => event.to.toString() === instance.address.toString())
    if (!hit) return undefined
    const meta = hit.event.meta.map(fieldLikeToFr)
    return { from: hit.event.from.toString(), meta, ...decodeTransferMeta(meta) }
  }

  /**
   * The claim/refund payout meta: the deposit event's memo and tag, when readable, else none. The
   * created lane stays on the funding transfer; the payout is a plain send.
   */
  private async payoutMeta(params: PaylinkParams): Promise<Fr[]> {
    let read: TransferMeta | undefined
    try {
      read = await this.readDepositMeta(params)
    } catch {
      read = undefined
    }
    return buildTransferMetaForSend({ memo: read?.memo, senderTag: read?.senderTag })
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
      window: PaylinkWindow
      /** Lock the claim to this email (zkJWT-gated at claim). Absent = direct flavor. */
      email?: { address: string; registryAddress: AztecAddress; vkeyHash: FieldLike }
      masterSecret: Fr
      /** See `PaylinkInitParams.memo` / `senderTag`. */
      memo?: string
      senderTag?: string
      /**
       * Hand one use of the creator's allowance to the escrow as a single-use note on the named
       * rail, so a link holder with no account can exit to Ethereum (`exitPaylinkWithVoucher`).
       * Rides the create batch as `gift_voucher`, filling it to `MAX_SPONSORED_CALLS`.
       */
      voucher?: { railId: number }
    },
    sponsor: PaylinkSponsorContext,
    options?: {
      operationId?: string
      /**
       * Receives the complete link before the passkey ceremony — the share URL can exist while the
       * deposit is still proving. Awaited, so a caller can persist it before the tx moves on.
       */
      onPrepared?: (params: CreatedPaylinkParams) => void | Promise<void>
    },
  ): Promise<SettledPaylinkParams> {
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

    const artifact = await this.contractService.getArtifactForContract(paylinkType)
    const paylinkKeys = await this.deriveDepositKeys(paylinkType, args.masterSecret)
    // Counterfactual initializerless escrow — fixed salt/deployer and zero initHash, so the link
    // fragment alone reconstructs the address. Deposit params are private calldata.
    const meta = this.depositMeta(paylinkType, {
      memo: args.memo,
      senderTag: args.senderTag,
      email: args.email?.address,
      paylinkKeys,
    })
    const depositArgs = this.getConstructorArgs(
      paylinkType,
      {
        amount: args.amount,
        hash: commitment ?? 0n,
        token: args.token,
        window: args.window,
        memo: args.memo,
        ...(args.email
          ? { registry_address: args.email.registryAddress, vkey_hash: args.email.vkeyHash }
          : {}),
      },
      meta,
    )
    const instance = await getContractInstanceFromInstantiationParams(artifact, {
      salt: new Fr(0n),
      publicKeys: paylinkKeys.publicKeys,
    })
    this.assertEscrowClass(paylinkType, instance)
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

    const prepared = await this.linkParams(paylinkType, instance, paylinkKeys)
    await options?.onPrepared?.(prepared)

    // One passkey signature covers the funding-pull intent AND unlocks the session.
    const pull = token.methods.transfer!(user, instance.address, args.amount, meta, 0)
    const intentHash = await computeAuthWitMessageHash(
      { caller: instance.address, action: pull },
      { chainId, version },
    )
    const authorized = await authorizeSponsoredBatch(
      this.wallet,
      this.contractService,
      sponsor,
      user,
      account.getAuthProvider(),
      [intentHash],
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
        railId: sponsor.railId,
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
        ...authorized,
        // The escrow is already in scope for its own notes, which the gift's tag also needs.
        ...(args.voucher
          ? {
              teeUnsignedInteractions: [
                giftVoucherInteraction(
                  this.wallet,
                  sponsor,
                  user,
                  instance.address,
                  args.voucher.railId,
                ),
              ],
            }
          : {}),
        gate: sponsor.subscribe?.gate,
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

    return { ...prepared, txHash }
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
    const prepared = await this.prepareSponsoredEscrow(claimParams, sponsor)
    const { escrow, user, meta } = prepared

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
        meta,
      )
    } else {
      claimInteraction = escrow.methods.claim!(user, Fr.random(), meta)
    }
    const sent = await this.sendSponsoredEscrowCall(prepared, claimInteraction, sponsor, options)
    return sent.txHash
  }

  /**
   * ClaimFPC-sponsored, TEE-attested `claim_to_l1` (both flavors): the escrow burns its whole
   * balance straight to `l1Recipient` through the oxide portal instead of paying the claimer's
   * account. Tips come out of the escrow amount; a zero processor tip may never be finalized. A
   * swap-on-withdraw passes the planned `SwapEscrow` as the recipient and rides its deploy
   * broadcast (`swapBroadcastCall`) in `teeUnsignedInteractions`, the seam
   * `exitToL1PrivateSponsored` exposes. Returns the burn tx hash and block so the caller can
   * track the withdrawal.
   */
  public async claimSponsoredPaylinkToL1(
    claimParams: PaylinkParams,
    l1Recipient: EthAddress,
    args: Omit<ClaimToL1Args, "l1Recipient"> & {
      /** Non-token calls riding the burn tx unsigned by the TEE. */
      teeUnsignedInteractions?: ContractFunctionInteraction[]
    },
    sponsor: PaylinkSponsorContext,
    options?: { operationId?: string; zkProof?: PaylinkL1Proof },
  ): Promise<{ txHash: string; blockNumber: number }> {
    const claimArgs = await paylinkL1ClaimArgs(
      claimParams.paylinkType,
      l1Recipient,
      args,
      options?.zkProof ?? args.zkProof,
    )
    const prepared = await this.prepareSponsoredEscrow(claimParams, sponsor)
    const { amount } = await this.readEscrowNote(prepared.escrow, prepared.account)
    assert(amount > args.processorTip + args.proverTip, "Paylink amount must cover tips")
    const interaction = prepared.escrow.methods.claim_to_l1!(...claimArgs)
    return this.sendSponsoredEscrowCall(prepared, interaction, sponsor, options, {
      teeUnsignedInteractions: args.teeUnsignedInteractions,
      // The escrow note sizes any swap escrow the caller planned; a burn of anything else would
      // strand it in an escrow that never executes.
      expectedWithdrawalAmount: amount,
    })
  }

  /** Rebuild the escrow in this PXE and register what a sponsored call on it needs. */
  private async prepareSponsoredEscrow(claimParams: PaylinkParams, sponsor: PaylinkSponsorContext) {
    const account = this.asObsidionAccount()
    const user = account.getAddress()
    const paylinkType = claimParams.paylinkType as ContractName
    const { instance, keys, depositTxHash } = await this.reconstructPaylinkContract(claimParams)
    const artifact = await this.contractService.getArtifactForContract(
      paylinkType,
      instance.address,
    )
    const escrow = Contract.at(instance.address, artifact, this.wallet)
    const fpcArtifact = await registerSponsorFpc(this.wallet, sponsor)
    const meta = await this.payoutMeta(claimParams)
    return { account, user, instance, keys, depositTxHash, escrow, fpcArtifact, claimParams, meta }
  }

  /**
   * Send one escrow interaction as an FPC-sponsored `outerCall` TEE operation, authorized by the
   * user's authwit over the call intent. Resolves once the tx is mined.
   */
  private async sendSponsoredEscrowCall(
    prepared: Awaited<ReturnType<PaylinkService["prepareSponsoredEscrow"]>>,
    interaction: ContractFunctionInteraction,
    sponsor: PaylinkSponsorContext,
    options?: { operationId?: string },
    extra?: Pick<SponsoredTeeOperationArgs, "teeUnsignedInteractions" | "expectedWithdrawalAmount">,
  ): Promise<{ txHash: string; blockNumber: number }> {
    const { account, user, instance, keys, depositTxHash, fpcArtifact } = prepared
    const { chainId, version } = await chainInfoFields(this.wallet)
    const token = await this.tokenService.getTokenContract()
    const intentHash = await computeAuthWitMessageHash(
      { caller: sponsor.fpcAddress, action: interaction },
      { chainId, version },
    )
    const authorized = await authorizeSponsoredBatch(
      this.wallet,
      this.contractService,
      sponsor,
      user,
      account.getAuthProvider(),
      [intentHash],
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
        railId: sponsor.railId,
        policy: sponsor.policy,
        user,
        tokenContract: token,
        signer: this.getTeeSigner(),
        operations: [
          {
            kind: "outerCall",
            interaction,
            additionalScopes: [instance.address],
          },
        ],
        buildOperationCall,
        resolveSpendMetadata: makePaylinkSpendMetadataResolver(instance, depositTxHash, keys),
        operationClassWitnesses: [await contractClassWitness(instance)],
        ...authorized,
        gate: sponsor.subscribe?.gate,
        ...extra,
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
    const receipt = (sent as { receipt?: TxReceipt }).receipt
    const txHash = receipt?.txHash?.toString()
    if (!txHash) throw new Error("sponsored paylink claim returned no tx hash")
    return { txHash, blockNumber: Number(receipt!.blockNumber) }
  }

  /**
   * ClaimFPC-sponsored, TEE-attested paylink refund (both flavors). The refund is
   * authorized BY the original sender (msg_sender is the FPC), so the escrow
   * consumes the sender's authwit over the fresh-nonce'd refund intent;
   * `execute_refund` still binds the payout to the note's sender_hash and
   * gates on time from the anchor block. Returns the refund tx hash.
   */
  public async refundSponsoredPaylink(
    claimParams: PaylinkParams,
    sponsor: PaylinkSponsorContext,
    options?: { operationId?: string; memo?: string },
  ): Promise<string> {
    const account = this.asObsidionAccount()
    const user = account.getAddress()
    const { chainId, version } = await chainInfoFields(this.wallet)

    const paylinkType = claimParams.paylinkType as ContractName
    const { instance, keys, depositTxHash } = await this.reconstructPaylinkContract(claimParams)
    const artifact = await this.contractService.getArtifactForContract(
      paylinkType,
      instance.address,
    )
    const escrow = Contract.at(instance.address, artifact, this.wallet)

    const token = await this.tokenService.getTokenContract()
    const fpcArtifact = await registerSponsorFpc(this.wallet, sponsor)

    const meta = buildTransferMetaForSend({ memo: options?.memo })
    const refundInteraction = escrow.methods.refund!(user, Fr.random(), meta)
    const refundIntentHash = await computeAuthWitMessageHash(
      { caller: sponsor.fpcAddress, action: refundInteraction },
      { chainId, version },
    )
    const authorized = await authorizeSponsoredBatch(
      this.wallet,
      this.contractService,
      sponsor,
      user,
      account.getAuthProvider(),
      [refundIntentHash],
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
        railId: sponsor.railId,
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
        resolveSpendMetadata: makePaylinkSpendMetadataResolver(instance, depositTxHash, keys),
        operationClassWitnesses: [await contractClassWitness(instance)],
        ...authorized,
        gate: sponsor.subscribe?.gate,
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
    assert(params.paylinkType === DEFAULT_CONTRACTS.paylinkSplit, "not a split link")
    const {
      contract,
      instance,
      keys: paylinkKeys,
      depositTxHash,
    } = await this.reconstructPaylinkContract(params)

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

    return { contract, instance, paylinkKeys, depositTxHash }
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
  ): Promise<SettledPaylinkParams> {
    const paylinkType = DEFAULT_CONTRACTS.paylinkSplit
    assert(args.expiresAt > BigInt(Math.floor(Date.now() / 1000)), "expiry must be in the future")
    const setup = this.splitSetupArgs(args)

    assert(args.paylinkKeys || args.masterSecret, "masterSecret or paylinkKeys is required")
    const paylinkKeys =
      args.paylinkKeys ?? (await this.deriveDepositKeys(paylinkType, args.masterSecret!))
    const { instance, artifact } = await this.getContractInstance(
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

    return {
      ...(await this.linkParams(paylinkType, instance, paylinkKeys)),
      txHash: sent.txHash,
      members: args.members,
      signerPubkeys: args.signerPubkeys,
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
      emptyTransferMeta(),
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

  /**
   * Which roster slots hold a pot note: every member with a contribution on the ledger. The
   * executor passes this to `distribute`, which pops exactly those slots.
   */
  private async fundedSplitSlots(contract: Contract, account: Account): Promise<boolean[]> {
    const funded: boolean[] = Array.from({ length: MAX_SPLIT_MEMBERS }, () => false)
    const scopes = { from: account.getAddress(), additionalScopes: [contract.address] }
    for (let page = 0; ; page++) {
      const sim = await contract.methods.view_contributions!(page).simulate(scopes)
      const [indices, values, limitReached] = sim.result as [bigint[], bigint[], boolean]
      for (let i = 0; i < values.length; i++) {
        if (BigInt(values[i] ?? 0n) !== 0n) funded[Number(indices[i])] = true
      }
      if (!limitReached) return funded
    }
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
   * pots the creator's. Consumes the pot terminally and pays every share straight to its member;
   * a payout wider than the contract's direct fan-out mints payout notes instead, which members
   * pull via {@link claimSplitPayout}. An escrow spend either way, so it rides the claim
   * pipeline with the escrow tagging the recipients' notes.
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
    const { contract, instance, paylinkKeys, depositTxHash } =
      await this.reconstructSplitContract(params)

    const interaction = contract.methods.distribute!(
      ...roster,
      this.sender.getAddress(),
      paddedAmounts,
      await this.fundedSplitSlots(contract, this.sender),
      buildDistributeSignatures(members.length, signatures),
      0,
    )
    return this.submitEscrowSpend(
      instance,
      paylinkKeys,
      depositTxHash,
      interaction,
      options,
      instance.address,
    )
  }

  /** Pull the caller's decided payout share (escrow → member; claim-shaped escrow spend). */
  public async claimSplitPayout(params: PaylinkParams, options?: MethodOptions) {
    const roster = this.splitRosterArgs(params)
    const { contract, instance, paylinkKeys, depositTxHash } =
      await this.reconstructSplitContract(params)

    const interaction = contract.methods.claim_payout!(...roster, this.sender.getAddress(), 0)
    return this.submitEscrowSpend(instance, paylinkKeys, depositTxHash, interaction, options)
  }

  /**
   * Reclaim the caller's own contributions after expiry. Pops at most a batch of contribution
   * notes per tx — a member with many contributions calls again until it reverts with
   * "nothing to refund".
   */
  public async refundSplitLink(params: PaylinkParams, options?: MethodOptions) {
    const roster = this.splitRosterArgs(params)
    const { contract, instance, paylinkKeys, depositTxHash } =
      await this.reconstructSplitContract(params)

    const interaction = contract.methods.refund!(...roster, this.sender.getAddress(), 0)
    return this.submitEscrowSpend(instance, paylinkKeys, depositTxHash, interaction, options)
  }

  /**
   * Shared claim-pipeline submit for every escrow-spending split leg. `sendMessagesAs` is
   * the escrow on legs that pay someone other than the caller: the recipient's PXE scans the
   * escrow's tags, not the executor's, so a note tagged by the executor is invisible to them.
   */
  private async submitEscrowSpend(
    instance: ContractInstanceWithAddress,
    paylinkKeys: PaylinkKeyMaterial,
    depositTxHash: TxHash | undefined,
    interaction: ContractFunctionInteraction,
    options?: MethodOptions,
    sendMessagesAs?: AztecAddress,
  ) {
    assertNotCancelled(options)
    const submitContext = this.buildClaimSubmitContext({
      paylinkInstance: instance,
      paylinkKeys,
      depositTxHash,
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
  ): Promise<SettledPaylinkParams> {
    const paylinkType = DEFAULT_CONTRACTS.paylinkSplit
    const setup = this.splitSetupArgs(args)

    const artifact = await this.contractService.getArtifactForContract(paylinkType)
    const paylinkKeys = await this.deriveDepositKeys(paylinkType, args.masterSecret)
    // No served-class check: the split escrow is derived from the bundled artifact, the link pins
    // that class, and the open ClaimFPC rail sponsors any call — a profile that predates the flavor
    // must not block it.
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
      ...(await this.linkParams(paylinkType, instance, paylinkKeys)),
      txHash,
      members: args.members,
      signerPubkeys: args.signerPubkeys,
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

  /**
   * Sponsored `distribute` — executes the payout on the members' off-chain signatures and pays
   * every share straight to its member (payout notes only past the contract's direct fan-out).
   * The escrow's notes are spent, so the leg is TEE-attested, and the escrow tags the recipients'
   * notes so every member's PXE finds theirs.
   */
  public async distributeSponsoredSplit(
    params: PaylinkParams,
    amounts: bigint[],
    signatures: PotMemberSignature[],
    sponsor: PaylinkSponsorContext,
    options?: { operationId?: string },
  ): Promise<string> {
    const { members } = this.splitRosterOf(params)
    const roster = this.splitRosterArgs(params)
    const { contract, instance, paylinkKeys, depositTxHash } =
      await this.reconstructSplitContract(params)
    const user = this.asObsidionAccount().getAddress()
    return this.sendSponsoredEscrowBatch({
      sponsor,
      instance,
      interaction: contract.methods.distribute!(
        ...roster,
        user,
        this.padSplitAmounts(members, amounts),
        await this.fundedSplitSlots(contract, this.asObsidionAccount()),
        buildDistributeSignatures(members.length, signatures),
        Fr.random(),
      ),
      escrowSpendTxHash: depositTxHash,
      escrowSpendKeys: paylinkKeys,
      messagesFromEscrow: true,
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
    const { contract, instance, paylinkKeys, depositTxHash } =
      await this.reconstructSplitContract(params)
    const user = this.asObsidionAccount().getAddress()
    return this.sendSponsoredEscrowBatch({
      sponsor,
      instance,
      interaction: contract.methods.claim_payout!(...roster, user, Fr.random()),
      escrowSpendTxHash: depositTxHash,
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
    const { contract, instance, paylinkKeys, depositTxHash } =
      await this.reconstructSplitContract(params)
    const user = this.asObsidionAccount().getAddress()
    return this.sendSponsoredEscrowBatch({
      sponsor,
      instance,
      interaction: contract.methods.refund!(...roster, user, Fr.random()),
      escrowSpendTxHash: depositTxHash,
      escrowSpendKeys: paylinkKeys,
      kind: "paylink-refund",
      operationId: options?.operationId,
    })
  }

  /**
   * The shared NO_FROM ClaimFPC batch for one split escrow call. Intent set: always the member's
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
    )

    // The note-only leg (setup) moves no tokens, so there is nothing for the TEE to attest — it
    // rides the plain ClaimFPC batch. The TEE wrap below is for the legs whose token accounting
    // the TEE must sign: the funding pull and the escrow-outward spends.
    const teeAttested = args.pullAmount !== undefined || args.escrowSpendTxHash !== undefined
    if (!teeAttested) {
      const outerCall = (await args.interaction.request()).calls[0]!
      const common = {
        fpcAddress: args.sponsor.fpcAddress,
        fpcArtifact,
        railId: args.sponsor.railId,
        policy: args.sponsor.policy,
        user,
        innerCalls: [accountCall.call, outerCall],
        classWitnesses: [accountCall.classWitness, await contractClassWitness(args.instance)],
        intentHashes,
        combinedAuthWitness: combinedWitness,
      }
      const gate = args.sponsor.subscribe?.gate
      const payload = gate
        ? await buildClaimSubscribePayload({ ...common, gate })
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
        railId: args.sponsor.railId,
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
        // An escrow-outward spend nullifies the escrow's own note, so it takes the paylink
        // resolver whether or not the link carries a funding tx — the note's creation tx anchors
        // it either way.
        resolveSpendMetadata: args.escrowSpendKeys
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
        gate: args.sponsor.subscribe?.gate,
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
}
