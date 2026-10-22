import {
  planPayout,
  planWithdrawal,
  type PlannedPayout,
  type WithdrawalDeployment,
  type WithdrawalOptions,
} from "./plainWithdrawal.js"
import type { PlainWithdrawalOperation, PortalWithdrawalState } from "../oxide/plainWithdrawal.js"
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
import { MAX_SPONSORED_CALLS } from "../feePaymentMethod/sponsoredCall.js"
import {
  type ClaimSponsorContext,
  type SigningOrigin,
  type SponsoredBatchAuthorization,
  assertUserTap,
  authorizeSponsoredBatch,
  chainInfoFields,
  contractClassWitness,
  registerSponsorFpc,
  giftVoucherInteraction,
  linkChainInfo,
} from "./claimSponsor.js"
import { buildOperationCall } from "./paylink/paylinkClaimSubmit.js"
import { buildTokenOperationCall } from "./tokenOperationCall.js"
import type { Operation } from "../oxide/index.js"
import { paylinkL1ClaimArgs, type PaylinkL1Proof } from "./paylink/paylinkL1Claim.js"
import {
  makePaylinkDepositSpendMetadataResolver,
  makePaylinkSpendMetadataResolver,
} from "./paylink/paylinkSpendMetadata.js"
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcPolicySponsorsAnyCall,
} from "../feePaymentMethod/claimSponsoredCall.js"
import { claimFpcSponsoredFee } from "../feePaymentMethod/claimFpcBatchGas.js"
import { getUserPayloadHash } from "@oxide/oxide-lib/content_hash.js"
import { MethodOptions, ServiceBase } from "./ServiceBase.js"
import { prepareDepositSubmit } from "./paylink/paylinkDepositSubmit.js"
import { TokenService } from "./TokenService.js"
import { ContractArtifact, FieldLike } from "@aztec/aztec.js/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  ContractName,
  ensureContractRegisteredInPXE,
} from "@obsidion/contracts"
import { WITHDRAW_META_LEN, emptyTransferMeta } from "@obsidion/core/constants"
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
import { EthAddress } from "@aztec/aztec.js/addresses"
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
import { MAX_SPLIT_MEMBERS, padSplitMembers } from "./paylink/processors/SplitPaylinkProcessor.js"
import {
  POT_ACTION_CODES,
  buildPotSignatures,
  computePotMetaHash,
  computeSplitImmutablesHash,
  decodePotSignature,
  packSplitConfigData,
  padPotProposal,
  padSplitSignerPubkeys,
  potProposalNullifier,
  potProposalProblem,
  potTerminalNullifier,
  type PotMemberSignature,
  type PotOutLeg,
  type PotProposal,
} from "./paylink/potSigning.js"
import {
  estimatePotBatch,
  maxInlinePotPushes,
  maxPotCredits,
  maxPotPushes,
  planPotPushBatches,
} from "./paylink/potBatch.js"
import {
  POT_CREDIT_BATCH,
  capSplitShares,
  padPotCredits,
  payoutTicketFromWire,
  payoutTicketProblem,
  planPotCreditBatches,
  potArrivalCommitment,
  potArrivalMessageHash,
  potArrivalNullifier,
  potArrivalSalt,
  potOutEscrow,
  potOutSalt,
  skyEscrowArgsFromWire,
  type PayoutTicket,
  type PotArrival,
  type PotOutDestination,
} from "./paylink/potArrivals.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import { isAlreadyClaimedDepositError } from "./depositReceipt.js"
import { getAddress, type Hex } from "viem"
import type { SplitLinkEnded, SplitLinkStatus, SplitPayoutMode } from "@obsidion/core/types"
import {
  computeAppNullifierHidingKey,
  deriveMasterNullifierHidingSecretKey,
} from "@aztec/stdlib/keys"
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
  withPaylinkKeysHidden,
} from "./paylink/paylinkKeys.js"
import { deriveDonationRelay } from "./paylink/donationRelay.js"
import { buildPaylinkNoteView, type PaylinkNoteView } from "./paylink/paylinkNoteData.js"
import {
  escrowInstancesForClasses,
  escrowInstancesForKnownClasses,
  linkEscrow,
  paylinkEscrowInstance,
  paylinkTypeOf,
} from "./paylink/paylinkEscrow.js"
import { escrowDepositTx, registerEscrow, sharedNoteRead } from "./paylink/escrowRegistration.js"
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
  // Split flavor: the pot's config. With the roster it is the escrow's immutables, so the
  // address commits to it and a call that states anything else proves nothing.
  potMode?: SplitPayoutMode
  potThreshold?: number
  /** Refund date, unix seconds; 0 or absent = none. Past it, any slot can be pushed to its member. */
  potExpiresAt?: bigint
  /** A pot that saves: the token it holds (zk-sUSDS). Absent = the wallet's token. Part of the immutables. */
  potToken?: AztecAddress
  /** A pot that saves: the sUSDS portal its arrivals come from. Absent = a DAI pot. Part of the immutables. */
  potArrivalPortal?: EthAddress
  // Split flavor, display only: the goal in base units, its date (unix seconds), and the group the
  // pot was started from.
  potGoal?: bigint
  potDate?: number
  potGroupId?: string
  /** Split flavor, display only: anyone holding the link may add to the pot, not only members. */
  potOpen?: boolean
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
  /** The creator's tag as the funding transfer asserts it: verify it against `from`. */
  senderTag?: string
  /** The funding transfer's sender, the creator. */
  from?: string
}

/** ClaimFPC sponsorship inputs for the `NO_FROM` paylink legs — see {@link ClaimSponsorContext}. */
export type PaylinkSponsorContext = ClaimSponsorContext

/** Same-batch L1 burn of a slice of the note the claim just created. Tips come out of `amount` at release. */
export type PaylinkClaimWithdraw = {
  l1Recipient: EthAddress
  amount: bigint
  proverTip: bigint
  withdrawal: WithdrawalOptions
}

/** Pay a claim with the link's own voucher (see `claimSponsoredPaylink`). */
export type VoucherClaimOptions = {
  /** The rail the creator gifted the voucher on (`createSponsoredPaylink`'s `voucher.railId`). */
  railId: number
  /**
   * Same-batch SIPA burn. Prefer the sibling `withdraw` on `claimSponsoredPaylink` when the claim
   * is not voucher-sponsored; this field remains so a voucher claim can carry the burn too.
   */
  withdraw?: PaylinkClaimWithdraw
}

/**
 * A claim asked to carry calls its batch has no room for: only a voucher `claim_with_withdrawal`
 * leaves slots free, and the FPC dispatches at most `MAX_SPONSORED_CALLS`. Thrown before anything is
 * proven, so the caller can send those calls on their own.
 */
export class ClaimBatchFullError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ClaimBatchFullError"
  }
}

/**
 * Where a `claim_to_l1` burns to and what it pays. A swap-on-withdraw passes the counterfactual
 * `SwapEscrow` from `planSwapOnWithdraw` as `l1Recipient` and its args as `withdrawal.swap`.
 */
export type ClaimToL1Args = {
  withdrawal: WithdrawalOptions
  l1Recipient: EthAddress
  /** Deducted from the L1 payout by the portal; the token rejects `prover_tip > amount`. */
  proverTip: bigint
  /** Email flavor only: zkJWT proof whose `caller` slot is `paylinkL1Caller(payout)`. Hex strings accepted. */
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

/**
 * Where a pot that saves burns: its zk-sUSDS through the Sky deployment's withdrawal executor, released
 * on that deployment's broadcaster, into an unstake escrow that Main's relayer runs.
 */
export interface PotOutflow {
  /** The Sky deployment. Its `l2Token` is the pot's token. */
  sky: WithdrawalDeployment
  /** The Sky portal's state at the burn. */
  portal: PortalWithdrawalState
  /** Main's L2 broadcaster: its relayer runs every Sky escrow. */
  mainBroadcaster: string
  /** L1 DAI, which the escrow holds and pays its tip in. */
  dai: EthAddress
  /** The Savings enclave's signer, which attests zk-sUSDS spends. */
  teeSigner: TeeSigner
}

/** The newest usable payout ticket for a slot, or undefined. Checked again before it is used. */
export type PotTicketSource = (slot: number) => PayoutTicket | undefined

export interface PotExecuteOptions {
  /** Required for a pot that saves. */
  outflow?: PotOutflow
  /** A pot that saves: the tickets its payout pushes use. */
  tickets?: PotTicketSource
  /** A pay of a pot that saves: the parked arrivals it may credit to cover its debits, when the
   * proposal names none. */
  arrivals?: PotArrival[]
  origin?: SigningOrigin
}

/** The payout pushes after a run, sent with no further signature. */
export interface PotFollowUps {
  txHashes: string[]
  /** Why they stopped. The run itself landed; any member's tap sends the rest. */
  error?: unknown
}

/** What running a proposal sent: the credits before it, its tx, and the pushes still going out. */
export interface PotExecution {
  txHash: string
  creditTxHashes: string[]
  /** Never rejects. */
  followUps: Promise<PotFollowUps>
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
  ): DepositArg[] {
    // TODO: we can probs do the same here for the other paylink types to make it cleaner.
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
   * fallback secret back. The escrow may be of any class the flavor has had; the link carries it.
   */
  public async recoverPaylinkFromTransfer(
    event: ScannedTransferEvent,
    masterSecret: Fr,
  ): Promise<RecoveredPaylinkParams | null> {
    const lane = event.paylinkCreated
    if (!lane) return null
    const paylinkType = paylinkTypeOf(lane.flavor)
    const funded = AztecAddress.fromStringUnsafe(event.to)
    const current = await paylinkEscrowInstance(
      this.contractService,
      lane.flavor,
      lane.secret,
      lane.fallbackKeyHash,
    )
    const instance = current.address.equals(funded)
      ? current
      : (await escrowInstancesForKnownClasses(this.contractService, paylinkType, current)).find(
          (candidate) => candidate.address.equals(funded),
        )
    if (!instance) return null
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

    const { amount } = await this.readEscrowNote(escrow)
    const token = (await this.tokenService.getTokenContract()).address
    const payout = await planPayout(
      this.wallet,
      this.contractService,
      token,
      { from: escrow.address, recipient: args.l1Recipient, amount, proverTip: args.proverTip },
      args.withdrawal,
    )
    const interaction = escrow.methods.claim_to_l1!(
      ...(await paylinkL1ClaimArgs(
        paylinkType,
        { executor: payout.plainWithdrawal.executor, userPayload: payout.userPayload },
        args.proverTip,
        args.zkProof,
      )),
    )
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
      teeUnsignedInteractions: payout.broadcasts,
      withdrawal: {
        declared: {
          executor: payout.plainWithdrawal.executor,
          userPayload: payout.userPayload,
          amount,
          proverTip: args.proverTip,
        },
        plainWithdrawal: payout.plainWithdrawal,
      },
    })
    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
      operationId: options?.operationId,
      kind: options?.kind,
    })
  }

  /**
   * The link's escrow in this PXE: keys derived from the secret, the instance they address under
   * the link's class, its tag source and its funding tx. Refuses a class this deployment never
   * reviewed, or another chain. Idempotent.
   */
  public async reconstructPaylinkContract(params: PaylinkParams): Promise<{
    contract: ContractBase
    instance: ContractInstanceWithAddress
    keys: PaylinkKeyMaterial
    /** Undefined until the deposit is mined; the spend then anchors on the note's creation tx. */
    depositTxHash?: TxHash
  }> {
    const { artifact, keys, instance } = await registerEscrow(
      { wallet: this.wallet, contractService: this.contractService },
      params,
    )
    const contract = Contract.at(instance.address, artifact, this.wallet)
    const deposit = await escrowDepositTx(this.wallet, instance)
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
   * `immutablesHash` is the new escrow's, for a flavor whose address commits to its config (a pot).
   */
  private async deriveDepositKeys(
    paylinkType: ContractName,
    masterSecret: Fr,
    immutablesHash?: Fr,
  ): Promise<PaylinkKeyMaterial> {
    const artifact = await this.contractService.getArtifactForContract(paylinkType)
    const classIds = await this.contractService.getKnownClassIds(paylinkType)
    const day = epochDay(Math.floor(Date.now() / 1000))
    // An earlier pot on a slot has its own config, so its address is unknown here: only its keys
    // show the slot is used.
    const keysInPxe = immutablesHash ? await this.registeredInstanceKeys() : undefined
    for (let n = 0; n < MAX_PAYLINK_NONCES_PER_DAY; n++) {
      const keys = await deriveDeterministicPaylinkKeys(masterSecret, day, n, paylinkType)
      if (keysInPxe?.has(keys.publicKeys.toString())) continue
      const instance = await getContractInstanceFromInstantiationParams(artifact, {
        salt: new Fr(0n),
        publicKeys: keys.publicKeys,
        immutablesHash,
      })
      if (await this.escrowSlotTaken(await escrowInstancesForClasses(instance, classIds))) continue
      return keys
    }
    throw new Error(`no free paylink nonce for day ${day} — daily creation cap reached`)
  }

  /** The public keys of every contract instance registered in this PXE. */
  private async registeredInstanceKeys(): Promise<Set<string>> {
    const keys = new Set<string>()
    for (const address of await this.wallet.pxe.getContracts()) {
      const instance = await this.wallet.pxe.getContractInstance(address)
      if (instance) keys.add(instance.publicKeys.toString())
    }
    return keys
  }

  /**
   * Whether a slot is already used under any class: one of its escrows is registered in this PXE (a
   * create pending or mined from this device) or initialized on chain (any device). Keys ignore the
   * class, so an escrow of another class at the same slot shares the new link's secret, and its
   * holder could claim both. Two devices allocating one slot at the same moment is not covered.
   */
  private async escrowSlotTaken(escrows: ContractInstanceWithAddress[]): Promise<boolean> {
    for (const escrow of escrows) {
      if (await this.wallet.pxe.getContractInstance(escrow.address)) return true
    }
    const initNullifiers = await Promise.all(
      escrows.map((escrow) =>
        computeSiloedPrivateInitializationNullifier(escrow.address, escrow.initializationHash),
      ),
    )
    const leaves = await this.wallet.node.findLeavesIndexes(
      "latest",
      MerkleTreeId.NULLIFIER_TREE,
      initNullifiers,
    )
    return leaves.some((leaf) => leaf?.data !== undefined)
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
   * Every path that derives an escrow instance to fund must call this, so a new link never uses a
   * class the deployment has moved off.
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

  /** The escrow a link addresses under the link's class. Nothing touches the PXE. */
  public async getContractAddress(params: PaylinkParams): Promise<AztecAddress> {
    if (params.paylinkType === DEFAULT_CONTRACTS.paylinkSplit) {
      const keys = await derivePaylinkKeys({
        secretKey: params.secret,
        fallbackKeyHash: params.fallbackKeyHash,
      })
      return (await this.splitInstance(params, keys)).instance.address
    }
    return (await linkEscrow(this.contractService, params)).instance.address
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
        classIds: await this.contractService.getKnownClassIds(paylinkType),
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
    return sharedNoteRead(this.wallet, contract.address, async () => {
      const sim = await contract.methods.sync_note!().simulate({
        from: from.equals(AztecAddress.ZERO) ? NO_FROM : from,
        additionalScopes: [contract.address],
      })
      return buildPaylinkNoteView(sim.result)
    })
  }

  /**
   * Everything chain says about a link: the escrow note (amount, windows, commitment) and the
   * funding transfer's lane (email, memo, sender tag). The transfer is read off the token the note names, so a
   * browser with no account and no token service still sees the memo. The transfer read is
   * fail-open: a note without its transfer still resolves, email-less.
   */
  public async resolveLink(
    params: PaylinkParams,
    account: Account = this.sender,
  ): Promise<ResolvedPaylink> {
    const { contract, instance, depositTxHash } = await this.reconstructPaylinkContract(params)
    const note = await this.readEscrowNote(contract, account)
    const deposit = await this.registerToken(note.tokenAddress)
      .then(() => this.readDepositMetaOf(instance, depositTxHash, note.tokenAddress))
      .catch(() => undefined)
    return {
      note,
      txHash: depositTxHash?.toString(),
      email: deposit?.paylinkCreated?.email,
      commitment: note.hash,
      memo: deposit?.memo,
      senderTag: deposit?.senderTag,
      from: deposit?.from,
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

  /** The PXE decrypts a token's Transfer events only once it holds that token contract. */
  private async registerToken(token: AztecAddress): Promise<void> {
    const artifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.oxideToken,
      token,
    )
    await ensureContractRegisteredInPXE(this.wallet.pxe, this.wallet.node, token, () =>
      Promise.resolve(artifact),
    )
  }

  private async readDepositMetaOf(
    instance: ContractInstanceWithAddress,
    txHash: TxHash | undefined,
    token: AztecAddress = this.tokenService.tokenAddress,
  ): Promise<DepositMeta | undefined> {
    const events = await this.wallet.getPrivateEvents<TransferEvent>(
      OxideTokenContract.events.Transfer,
      {
        ...(txHash ? { txHash } : {}),
        contractAddress: token,
        scopes: [instance.address],
      },
    )
    const hit = events.find(({ event }) => event.to.toString() === instance.address.toString())
    if (!hit) return undefined
    const meta = hit.event.meta.map(fieldLikeToFr)
    return { from: hit.event.from.toString(), meta, ...decodeTransferMeta(meta) }
  }

  /**
   * The claim payout meta: the deposit event's memo and tag, when readable, plus the payout lane
   * that lets the claimer rebuild this claim on a fresh device. A refund carries no lane.
   */
  private async payoutMeta(params: PaylinkParams): Promise<Fr[]> {
    let read: TransferMeta | undefined
    try {
      read = await this.readDepositMeta(params)
    } catch {
      read = undefined
    }
    return buildTransferMetaForSend({
      memo: read?.memo,
      senderTag: read?.senderTag,
      paylinkPayout: {
        flavor: params.paylinkType === DEFAULT_CONTRACTS.paylinkEmail ? "email" : "direct",
        secret: params.secret,
        fallbackKeyHash: params.fallbackKeyHash,
      },
    })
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
      { chainId, version },
      "tap",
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
   *
   * With `options.voucher` the link pays for itself: `sponsor` is the voucher rail, the escrow is
   * the batch's user and its gifted note pays, so the recipient needs no subscription — an account
   * fresh from signup claims for free. The option names the rail the voucher was gifted on, and a
   * sponsor on any other rail is refused before the escrow is read: the escrow holds no note there,
   * and the batch would only fail in proving. `options.withdraw` (or `voucher.withdraw`) is a second
   * operation in that same tx, not a follow-up: it burns a slice of the claimed note to L1 (the registration SIPA).
   * `options.broadcasts` ride the same batch unsigned by the enclave (the registration SIPA's own
   * broadcast); a batch with no room for them throws {@link ClaimBatchFullError} first.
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
      voucher?: VoucherClaimOptions
      /** Same-batch burn; set even when the claim pays on the registered rail rather than a voucher. */
      withdraw?: PaylinkClaimWithdraw
      /** Calls the enclave does not sign that ride the claim batch, e.g. a SIPA broadcast. */
      broadcasts?: ContractFunctionInteraction[]
      /** A claim the wallet starts by itself passes "background": it throws `NeedsUserTap` where a
       * signature is needed. */
      origin?: SigningOrigin
    },
  ): Promise<string> {
    const isEmail = claimParams.paylinkType === DEFAULT_CONTRACTS.paylinkEmail
    assert(
      claimParams.paylinkType === DEFAULT_CONTRACTS.paylinkDirect || isEmail,
      `sponsored claim supports direct and email paylinks, got ${claimParams.paylinkType}`,
    )
    if (options?.voucher && options.voucher.railId !== sponsor.railId) {
      throw new Error(
        `a voucher claim rides the rail its voucher was gifted on (rail ${options.voucher.railId}), ` +
          `not the sponsor's rail ${sponsor.railId}`,
      )
    }
    const prepared = await this.prepareSponsoredEscrow(claimParams, sponsor)
    const { escrow, user, meta } = prepared
    const voucherBurn = options?.voucher?.withdraw
    const broadcasts = options?.broadcasts ?? []
    if (!isEmail && voucherBurn && escrow.methods.claim_with_withdrawal) {
      return (
        await this.claimWithWithdrawal(
          prepared,
          voucherBurn,
          sponsor,
          options?.operationId,
          broadcasts,
        )
      ).txHash
    }
    if (broadcasts.length > 0) {
      throw new ClaimBatchFullError(
        "only a voucher claim that burns through claim_with_withdrawal has room for extra calls",
      )
    }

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
   * balance to `l1Recipient` through the plain withdrawal executor instead of paying the claimer's
   * account. The prover tip and the relayer tip come out of the escrow amount. A swap-on-withdraw
   * passes the planned `SwapEscrow` as the recipient and its args as `withdrawal.swap`. Returns the
   * burn tx hash and block so the caller can track the withdrawal.
   */
  public async claimSponsoredPaylinkToL1(
    claimParams: PaylinkParams,
    l1Recipient: EthAddress,
    args: Omit<ClaimToL1Args, "l1Recipient">,
    sponsor: PaylinkSponsorContext,
    options?: { operationId?: string; zkProof?: PaylinkL1Proof },
  ): Promise<{ txHash: string; blockNumber: number }> {
    const prepared = await this.prepareSponsoredEscrow(claimParams, sponsor)
    const { amount } = await this.readEscrowNote(prepared.escrow, prepared.account)
    const payout = await planPayout(
      this.wallet,
      this.contractService,
      (
        await this.tokenService.getTokenContract()
      ).address,
      { from: prepared.escrow.address, recipient: l1Recipient, amount, proverTip: args.proverTip },
      args.withdrawal,
    )
    const claimArgs = await paylinkL1ClaimArgs(
      claimParams.paylinkType,
      { executor: payout.plainWithdrawal.executor, userPayload: payout.userPayload },
      args.proverTip,
      options?.zkProof ?? args.zkProof,
    )
    const interaction = prepared.escrow.methods.claim_to_l1!(...claimArgs)
    return this.sendSponsoredEscrowCall(prepared, interaction, sponsor, options, {
      teeUnsignedInteractions: payout.broadcasts,
      plainWithdrawal: payout.plainWithdrawal,
      withdrawals: [
        {
          executor: payout.plainWithdrawal.executor,
          userPayload: payout.userPayload,
          amount,
          proverTip: args.proverTip,
        },
      ],
      // The escrow note sizes any swap escrow the caller planned; a burn of anything else would
      // strand it in an escrow that never executes.
      expectedWithdrawalAmount: amount,
    })
  }

  /**
   * A voucher claim whose escrow burns the registration slice itself: `claim_with_withdrawal` pays
   * `withdraw` to L1 and the rest to this account, so the batch has no account call and no passkey
   * assertion. Only escrow classes carrying that function take this path.
   */
  private async claimWithWithdrawal(
    prepared: Awaited<ReturnType<PaylinkService["prepareSponsoredEscrow"]>>,
    withdraw: PaylinkClaimWithdraw,
    sponsor: PaylinkSponsorContext,
    operationId?: string,
    broadcasts: ContractFunctionInteraction[] = [],
  ): Promise<{ txHash: string; blockNumber: number }> {
    const { escrow, user, meta } = prepared
    const payout = await planPayout(
      this.wallet,
      this.contractService,
      (
        await this.tokenService.getTokenContract()
      ).address,
      {
        from: escrow.address,
        recipient: withdraw.l1Recipient,
        amount: withdraw.amount,
        proverTip: withdraw.proverTip,
      },
      withdraw.withdrawal,
    )
    // The claim, the release broadcast, the extra calls and `publish_da`.
    const calls = 2 + payout.broadcasts.length + broadcasts.length
    if (calls > MAX_SPONSORED_CALLS) {
      throw new ClaimBatchFullError(
        `the claim batch would need ${calls} calls; the FPC dispatches at most ${MAX_SPONSORED_CALLS}`,
      )
    }
    // A per-call policy budgets each call at its worst case, which for this batch with a broadcast
    // riding it sums above the flat caps the deployment prices; only an open policy declares those.
    if (broadcasts.length > 0 && !claimFpcPolicySponsorsAnyCall(sponsor.policy)) {
      throw new ClaimBatchFullError(
        "a per-call policy cannot sponsor a claim with a withdrawal and a broadcast in one batch",
      )
    }
    const interaction = escrow.methods.claim_with_withdrawal!(
      user,
      withdraw.amount,
      payout.plainWithdrawal.executor,
      getUserPayloadHash(payout.userPayload),
      withdraw.proverTip,
      meta,
    )
    return this.sendSponsoredEscrowCall(
      prepared,
      interaction,
      sponsor,
      { operationId, voucher: { railId: sponsor.railId } },
      {
        accountFree: true,
        teeUnsignedInteractions: [...payout.broadcasts, ...broadcasts],
        plainWithdrawal: payout.plainWithdrawal,
        withdrawals: [
          {
            executor: payout.plainWithdrawal.executor,
            userPayload: payout.userPayload,
            amount: withdraw.amount,
            proverTip: withdraw.proverTip,
          },
        ],
        expectedWithdrawalAmount: withdraw.amount,
      },
    )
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
    options?: {
      operationId?: string
      voucher?: VoucherClaimOptions
      withdraw?: PaylinkClaimWithdraw
      origin?: SigningOrigin
    },
    extra?: Pick<
      SponsoredTeeOperationArgs,
      "teeUnsignedInteractions" | "expectedWithdrawalAmount" | "plainWithdrawal"
    > & {
      withdrawals?: PlainWithdrawalOperation[]
      /** The escrow pays and its call needs no authwit, so the account authorizes nothing. */
      accountFree?: boolean
    },
  ): Promise<{ txHash: string; blockNumber: number }> {
    const { account, user, instance, keys, depositTxHash, fpcArtifact } = prepared
    const { chainId, version } = await chainInfoFields(this.wallet)
    const token = await this.tokenService.getTokenContract()
    const intentHash = await computeAuthWitMessageHash(
      { caller: sponsor.fpcAddress, action: interaction },
      { chainId, version },
    )
    const withdraw = options?.withdraw ?? options?.voucher?.withdraw
    const planned =
      withdraw &&
      (await planWithdrawal(
        this.wallet,
        this.contractService,
        token.address,
        {
          from: user,
          recipient: withdraw.l1Recipient,
          amount: withdraw.amount,
          proverTip: withdraw.proverTip,
          authwitNonce: Fr.random(),
        },
        withdraw.withdrawal,
      ))
    const withdrawOp: Operation | undefined = planned?.operation
    const intentHashes = [intentHash]
    if (withdrawOp) {
      intentHashes.push(
        await computeAuthWitMessageHash(
          { caller: sponsor.fpcAddress, action: buildTokenOperationCall(token, withdrawOp, []) },
          { chainId, version },
        ),
      )
    }
    const authorized = extra?.accountFree
      ? undefined
      : await authorizeSponsoredBatch(
          this.wallet,
          this.contractService,
          sponsor,
          user,
          account.getAuthProvider(),
          intentHashes,
          { chainId, version },
          options?.origin ?? "tap",
        )
    // The voucher is the escrow's note, so the escrow pays; the account still authorizes its calls.
    const payer = options?.voucher ? instance.address : user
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
        user: payer,
        ...(authorized && { intentsAccount: user, ...authorized }),
        tokenContract: token,
        signer: this.getTeeSigner(),
        operations: [
          {
            kind: "outerCall",
            interaction,
            additionalScopes: [instance.address],
            withdrawals: extra?.withdrawals,
          },
          ...(withdrawOp ? [withdrawOp] : []),
        ],
        buildOperationCall: (op, capsules) =>
          op.kind === "outerCall"
            ? buildOperationCall(op, capsules)
            : buildTokenOperationCall(token, op, capsules),
        resolveSpendMetadata: makePaylinkSpendMetadataResolver(instance, depositTxHash, keys),
        operationClassWitnesses: [
          await contractClassWitness(instance),
          ...(withdrawOp ? [undefined] : []),
        ],
        gate: sponsor.subscribe?.gate,
        teeUnsignedInteractions: [
          ...(extra?.teeUnsignedInteractions ?? []),
          ...(planned?.broadcasts ?? []),
        ],
        plainWithdrawal: extra?.plainWithdrawal ?? planned?.plainWithdrawal,
        expectedWithdrawalAmount: extra?.expectedWithdrawalAmount,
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
      { chainId, version },
      "tap",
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

  // ─── Split links (shared pot) ────────────────────────────────────────────────
  //
  // Every call submits from the member's own account or, through the sponsored twins, the ClaimFPC.
  // Token movement takes two shapes: a funding pull (member → pot, same as a deposit) and a pot
  // spend (pot → anyone, same as a claim). Every action but `fund` and `push` is a proposal the
  // members sign off-chain with their pot keys (`potSigning.ts`); the call carries the signatures.
  // Close credits each member's payout to their slot, and `push` pays credited slots out to their
  // own members. Anyone holding the link may push, so nobody claims.

  private splitRosterOf(params: PaylinkParams) {
    return PaylinkService.splitRoster(params)
  }

  public static splitRoster(params: PaylinkParams): {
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

  private splitConfigOf(params: PaylinkParams) {
    return PaylinkService.splitConfig(params)
  }

  /** The pot's config off the link, checked for the shape the contract binds. */
  private static splitConfig(params: PaylinkParams): {
    mode: SplitPayoutMode
    threshold: number
    memberCount: number
    expiresAt: bigint
  } {
    const { members } = PaylinkService.splitRoster(params)
    const mode = params.potMode ?? "multisig"
    const threshold = params.potThreshold
    const expiresAt = params.potExpiresAt ?? 0n
    assert(threshold !== undefined, "split link params carry no config")
    assert(
      threshold >= 1 && threshold <= members.length,
      "threshold must be between 1 and the member count",
    )
    assert(mode === "multisig" || threshold === 1, "creator-only pots use threshold 1")
    return { mode, threshold, memberCount: members.length, expiresAt }
  }

  /** The token the pot holds. */
  private splitTokenOf(params: PaylinkParams): AztecAddress {
    return params.potToken ?? this.tokenService.tokenAddress
  }

  /** The sUSDS portal a pot that saves takes arrivals from; zero for a DAI pot. */
  private splitArrivalPortalOf(params: PaylinkParams): EthAddress {
    return params.potArrivalPortal ?? EthAddress.ZERO
  }

  /** Whether the pot holds zk-sUSDS and pays out by burns. */
  public splitSaves(params: PaylinkParams): boolean {
    return !this.splitArrivalPortalOf(params).isZero()
  }

  /** The escrow's immutables: the roster, the packed config, the token and the arrival portal. */
  private splitImmutablesHash(params: PaylinkParams): Fr {
    const { members, signerPubkeys } = this.splitRosterOf(params)
    return computeSplitImmutablesHash(
      members,
      signerPubkeys,
      packSplitConfigData(this.splitConfigOf(params)),
      this.splitTokenOf(params),
      this.splitArrivalPortalOf(params),
    )
  }

  /**
   * The calldata every split entrypoint takes: padded members, pubkey coordinates, the packed
   * config, the token and the arrival portal. The contract hashes them into the immutables and
   * checks the address.
   */
  private splitRosterArgs(
    params: PaylinkParams,
  ): [AztecAddress[], Fr[], Fr[], Fr, AztecAddress, EthAddress] {
    const { members, signerPubkeys } = this.splitRosterOf(params)
    const { x, y } = padSplitSignerPubkeys(signerPubkeys)
    return [
      padSplitMembers(members),
      x,
      y,
      packSplitConfigData(this.splitConfigOf(params)),
      this.splitTokenOf(params),
      this.splitArrivalPortalOf(params),
    ]
  }

  /** The pot's instance under this build's artifact: the link's keys plus its immutables. */
  private async deriveSplitInstance(immutablesHash: Fr, keys: PaylinkKeyMaterial) {
    const artifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.paylinkSplit,
    )
    const instance = await getContractInstanceFromInstantiationParams(artifact, {
      salt: new Fr(0n),
      publicKeys: keys.publicKeys,
      immutablesHash,
    })
    return { artifact, instance }
  }

  /** A link's pot instance, refused when the link names another class. */
  private async splitInstance(params: PaylinkParams, keys: PaylinkKeyMaterial) {
    const derived = await this.deriveSplitInstance(this.splitImmutablesHash(params), keys)
    assertLinkClass(params, derived.instance)
    return derived
  }

  /** (wallet → escrow|member keys already registered) — dedupes the per-open tag registrations. */
  private static readonly registeredSplitTagSecrets = new WeakMap<object, Set<string>>()

  private async reconstructSplitContract(params: PaylinkParams) {
    const paylinkKeys = await derivePaylinkKeys({
      secretKey: params.secret,
      fallbackKeyHash: params.fallbackKeyHash,
    })
    const { artifact, instance } = await this.splitInstance(params, paylinkKeys)
    assertLinkChain(params, await linkChainInfo(this.wallet))
    await registerPaylinkContractWithKeys({
      wallet: this.wallet,
      instance,
      artifact,
      keyMaterial: paylinkKeys,
    })
    // The escrow tags every note it emits as itself; this makes those tags scannable here.
    await this.wallet.registerSender(instance.address)
    const contract = Contract.at(instance.address, artifact, this.wallet)

    // A sponsored `fund` tags the escrow's token note (funder → escrow) — the batch sends
    // messages as the funder, and the oxide token doesn't override the note's sender. Other
    // members' PXEs scan the escrow's tags only for senders they know, so without these
    // registrations a member never discovers contributions they didn't make and a pot spend
    // can't use them. The link carries everything needed: the escrow's viewing key plus the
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
   * Mint a pot link: derive the per-link keys and register the counterfactual escrow whose
   * address commits to the roster, config, token and arrival portal. Nothing goes on chain — the
   * first contribution is the pot's first call — so the link is ready as soon as this returns. The
   * sender is the creator and must be roster slot 0. `expiresAt` (0 or absent = none) is the refund
   * date. A pot that saves passes the profile's zk-sUSDS as `token` and its sUSDS portal as
   * `arrivalPortal`; a DAI pot passes the wallet's token and no portal.
   */
  public async mintSplitLink(args: {
    members: AztecAddress[]
    signerPubkeys: PublicKey[]
    threshold: number
    mode?: SplitPayoutMode
    expiresAt?: bigint
    token: AztecAddress
    arrivalPortal?: EthAddress
    goal?: bigint
    date?: number
    groupId?: string
    paylinkKeys?: PaylinkKeyMaterial
    masterSecret?: Fr
  }): Promise<CreatedPaylinkParams> {
    const paylinkType = DEFAULT_CONTRACTS.paylinkSplit
    const arrivalPortal = args.arrivalPortal ?? EthAddress.ZERO
    const saves = !arrivalPortal.isZero()
    assert(!args.token.isZero(), "split link token required")
    assert(
      saves || args.token.equals(this.tokenService.tokenAddress),
      `split link token ${args.token.toString()} does not match the wallet's token`,
    )
    assert(args.members[0]!.equals(this.sender.getAddress()), "the creator must be roster slot 0")
    assert(
      args.signerPubkeys.length === args.members.length,
      "one signer pubkey per member required",
    )
    const expiresAt = args.expiresAt ?? 0n
    assert(
      expiresAt === 0n || expiresAt > BigInt(Math.floor(Date.now() / 1000)),
      "the refund date must be in the future",
    )
    assert(args.paylinkKeys || args.masterSecret, "masterSecret or paylinkKeys is required")

    const config = {
      paylinkType,
      members: args.members,
      signerPubkeys: args.signerPubkeys,
      potMode: args.mode ?? "multisig",
      potThreshold: args.threshold,
      potExpiresAt: expiresAt,
      ...(saves && { potToken: args.token, potArrivalPortal: arrivalPortal }),
    }
    // The link has no class id yet — the instance is what yields it — so derive from the
    // immutables alone; the shape checks run on the same fields every later call binds.
    const immutablesHash = this.splitImmutablesHash(config as PaylinkParams)
    const paylinkKeys =
      args.paylinkKeys ??
      (await this.deriveDepositKeys(paylinkType, args.masterSecret!, immutablesHash))
    const { artifact, instance } = await this.deriveSplitInstance(immutablesHash, paylinkKeys)
    await registerPaylinkContractWithKeys({
      wallet: this.wallet,
      instance,
      artifact,
      keyMaterial: paylinkKeys,
    })
    await this.wallet.registerSender(instance.address)

    return {
      ...(await this.linkParams(paylinkType, instance, paylinkKeys)),
      members: args.members,
      signerPubkeys: args.signerPubkeys,
      potMode: config.potMode,
      potThreshold: args.threshold,
      potExpiresAt: expiresAt,
      ...(saves && { potToken: args.token, potArrivalPortal: arrivalPortal }),
      ...(args.goal !== undefined && { potGoal: args.goal }),
      ...(args.date !== undefined && { potDate: args.date }),
      ...(args.groupId !== undefined && { potGroupId: args.groupId }),
    }
  }

  /**
   * Contribute to the pot. Any member, any amount, any number of times, until it closes. The
   * funding pull (sender → escrow inside `fund`) is the same staged token shape as a paylink
   * deposit, so it rides `prepareDepositSubmit` for the TEE capsules and authwit.
   */
  public async fundSplitLink(
    params: PaylinkParams,
    amount: bigint,
    options?: MethodOptions<{
      resolveSpendMetadata?: SpendMetadataResolver
      resolveDepositSpendMetadata?: DepositSpendMetadataResolver
    }>,
  ) {
    assert(amount > 0n, "amount must be greater than 0")
    assert(!this.splitSaves(params), "a pot that saves is funded on the sponsored rail")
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
      },
    )
  }

  /** Each slot's (total, closed), roster length. After close a non-zero total is an unpushed payout. */
  private async readSplitSlots(
    params: PaylinkParams,
    contract: Contract,
    account: Account,
  ): Promise<{ totals: bigint[]; closed: boolean[] }> {
    const memberCount = this.splitRosterOf(params).members.length
    const sim = await contract.methods.view_slots!().simulate({
      from: account.getAddress(),
      additionalScopes: [contract.address],
    })
    const [, totals, closed] = sim.result as [boolean[], bigint[], boolean[]]
    return {
      totals: totals.slice(0, memberCount).map((t) => BigInt(t)),
      closed: closed.slice(0, memberCount).map(Boolean),
    }
  }

  /** The escrow's app nullifier hiding key: what keys its proposal and terminal nullifiers. */
  private async potNhkApp(instance: ContractInstanceWithAddress, keys: PaylinkKeyMaterial) {
    return computeAppNullifierHidingKey(
      deriveMasterNullifierHidingSecretKey(keys.secretKey),
      instance.address,
    )
  }

  /**
   * Which of the pot's (unsiloed) nullifiers exist. Each query asks for a fixed
   * {@link PaylinkService.POT_PROBE_WIDTH}, padded with random decoys, so its size does not tell the
   * node how many proposals are open.
   */
  private async potNullifiersExist(pot: AztecAddress, inner: Fr[]): Promise<boolean[]> {
    const width = PaylinkService.POT_PROBE_WIDTH
    const found: boolean[] = []
    for (let i = 0; i < inner.length; i += width) {
      const chunk = await Promise.all(inner.slice(i, i + width).map((n) => siloNullifier(pot, n)))
      const query = [...chunk, ...Array.from({ length: width - chunk.length }, () => Fr.random())]
      const leaves = await this.wallet.node.findLeavesIndexes(
        "latest",
        MerkleTreeId.NULLIFIER_TREE,
        query,
      )
      for (let j = 0; j < chunk.length; j++) found.push(leaves[j]?.data !== undefined)
    }
    return found
  }

  private static readonly POT_PROBE_WIDTH = 16

  /** A token other than the wallet's, registered in this PXE. */
  private async tokenAt(address: AztecAddress): Promise<Contract> {
    const artifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.oxideToken,
      address,
    )
    await ensureContractRegisteredInPXE(
      this.wallet.pxe,
      this.wallet.node,
      address,
      async () => artifact,
    )
    return Contract.at(address, artifact, this.wallet)
  }

  /** How the pot ended, read off its terminal nullifiers. */
  private async splitEnded(
    instance: ContractInstanceWithAddress,
    keys: PaylinkKeyMaterial,
  ): Promise<SplitLinkEnded | null> {
    const nhkApp = await this.potNhkApp(instance, keys)
    const [closed, refunded] = await this.potNullifiersExist(instance.address, [
      potTerminalNullifier("close", nhkApp),
      potTerminalNullifier("refund", nhkApp),
    ])
    return closed ? "closed" : refunded ? "refunded" : null
  }

  /** Whether each proposal (by hash) has run, or was superseded or cancelled. */
  public async executedPotProposals(
    params: PaylinkParams,
    proposalHashes: (Fr | string)[],
  ): Promise<boolean[]> {
    const { instance, paylinkKeys } = await this.reconstructSplitContract(params)
    const nhkApp = await this.potNhkApp(instance, paylinkKeys)
    return this.potNullifiersExist(
      instance.address,
      proposalHashes.map((hash) => potProposalNullifier(hash, nhkApp)),
    )
  }

  /**
   * Where an out leg burns to, rebuilt from its `build`: a member's escrow from their payout ticket,
   * or an outsider's from the link secret and the recipient. The recipient commitment never comes
   * from the wire.
   */
  private async potOutDestinationOf(
    params: PaylinkParams,
    out: PotOutLeg,
  ): Promise<PotOutDestination> {
    const build = out.build
    assert(build, "an out leg needs its build")
    const nonce = build.escrowArgs.nonce as Hex
    let recipientCommitment: string
    if (build.kind === "member") {
      assert(build.member, "a member payout names its ticket")
      const named = payoutTicketFromWire(build.member.ticket).destination
      const ticketArgs = named.escrowArgs
      assert(
        named.factory.toLowerCase() === build.factory.toLowerCase() &&
          named.releaseTip === BigInt(build.releaseTip) &&
          ticketArgs.route === build.escrowArgs.route &&
          ticketArgs.recoveryCommitment.toLowerCase() === build.escrowArgs.recoveryCommitment &&
          ticketArgs.relayerTip === BigInt(build.escrowArgs.relayerTip) &&
          ticketArgs.nonce.toLowerCase() === nonce,
        "the out leg differs from the member's ticket",
      )
      recipientCommitment = ticketArgs.recipientCommitment
    } else {
      assert(build.outsider, "an outsider payout names its recipient")
      recipientCommitment = (
        await computeRecipientCommitment(
          potOutSalt(params.secret, nonce),
          AztecAddress.fromStringUnsafe(build.outsider.recipient),
        )
      ).toString()
    }
    return {
      factory: getAddress(build.factory),
      escrowArgs: skyEscrowArgsFromWire({
        ...build.escrowArgs,
        recipientCommitment: recipientCommitment.toLowerCase(),
      }),
      releaseTip: BigInt(build.releaseTip),
    }
  }

  /** A burn of `amount` from the pot to `destination`: the declared withdrawal and its broadcasts. */
  private async planPotBurn(
    params: PaylinkParams,
    pot: AztecAddress,
    destination: PotOutDestination,
    amount: bigint,
    outflow: PotOutflow,
  ): Promise<{ withdrawal: PotWithdrawal; leg: PotOutLeg }> {
    const { escrow, userPayload, run } = potOutEscrow(destination, outflow.dai)
    const payout = await planPayout(
      this.wallet,
      this.contractService,
      this.splitTokenOf(params),
      { from: pot, recipient: escrow, amount },
      {
        tuple: outflow.sky,
        portal: outflow.portal,
        escrow: {
          escrow,
          userPayload,
          l1Operation: run,
          broadcaster: outflow.mainBroadcaster,
          sky: { ...destination.escrowArgs, factory: destination.factory },
        },
      },
    )
    return {
      withdrawal: {
        declared: {
          executor: payout.plainWithdrawal.executor,
          userPayload: payout.userPayload,
          amount,
          proverTip: 0n,
        },
        plainWithdrawal: payout.plainWithdrawal,
        broadcasts: payout.broadcasts,
      },
      leg: {
        l1Executor: payout.plainWithdrawal.executor,
        userPayloadHash: getUserPayloadHash(payout.userPayload),
        amount,
        meta: payout.meta,
      },
    }
  }

  /** The pot's zk-sUSDS and the enclave that attests its spends. */
  private async potTokenOverride(params: PaylinkParams, outflow: PotOutflow | undefined) {
    if (!this.splitSaves(params)) return undefined
    assert(outflow, "a pot that saves needs its outflow")
    return {
      tokenContract: await this.tokenAt(this.splitTokenOf(params)),
      teeSigner: outflow.teeSigner,
    }
  }

  /**
   * The call that runs `proposal`, and what its send needs. A DAI pot's close, refund or sweep pays
   * out the credited slots it has room for in the same tx; {@link pushSplitCredits} pushes the rest.
   * A pot that saves pays every slot out afterwards by `push_out`, one burn per tx.
   */
  private async buildPotRun(
    params: PaylinkParams,
    proposal: PotProposal,
    signatures: PotMemberSignature[],
    run: {
      executor: AztecAddress
      authwitNonce: Fr
      sponsored: boolean
      outflow?: PotOutflow
    },
  ): Promise<PotRun> {
    const { members } = this.splitRosterOf(params)
    const memberCount = members.length
    const problem = potProposalProblem(proposal, memberCount)
    if (problem) throw new Error(`pot proposal: ${problem}`)
    const saves = this.splitSaves(params)
    if (saves && proposal.legs.length > 0) throw new Error("a pot that saves pays no legs")
    if (!saves && proposal.out) throw new Error("a DAI pot never burns")
    const roster = this.splitRosterArgs(params)
    const pot = await this.reconstructSplitContract(params)
    const { contract, instance } = pot
    const padded = padPotProposal(proposal)
    const sigs = buildPotSignatures(memberCount, signatures)
    const tail = [padded.memoHash, padded.supersedes, proposal.salt, proposal.validUntil] as const
    const action = POT_ACTION_CODES[proposal.action]

    // In a pot that saves only a burn moves tokens.
    let burn: { withdrawal: PotWithdrawal; leg: PotOutLeg } | undefined
    let tokenOverride: { tokenContract: Contract; teeSigner: TeeSigner } | undefined
    if (proposal.out) {
      assert(run.outflow, "an out leg needs its outflow")
      const destination = await this.potOutDestinationOf(params, proposal.out)
      burn = await this.planPotBurn(
        params,
        instance.address,
        destination,
        proposal.out.amount,
        run.outflow,
      )
      assertSignedOutMove(proposal.out, burn.leg)
      tokenOverride = await this.potTokenOverride(params, run.outflow)
    }
    const out = proposal.out
    const outArgs = out
      ? ([out.l1Executor, out.userPayloadHash, out.amount, out.meta] as const)
      : ([EthAddress.ZERO, Fr.ZERO, 0n, zeroWithdrawMeta()] as const)

    /** The first slots with a credit, as many as fit the tx. A pot that saves pushes none inline. */
    const inlinePushes = (credits: bigint[]): boolean[] => {
      const room = saves
        ? 0
        : maxInlinePotPushes(proposal, {
            memberCount,
            sponsored: run.sponsored,
            newRecipients: proposal.legs.length,
          })
      const pushes = Array.from({ length: MAX_SPLIT_MEMBERS }, () => false)
      let left = room
      credits.forEach((credit, i) => {
        if (credit > 0n && left > 0) {
          pushes[i] = true
          left--
        }
      })
      return pushes
    }

    switch (proposal.action) {
      case "pay":
        return {
          pot,
          interaction: contract.methods.pay!(
            ...roster,
            run.executor,
            padded.recipients,
            padded.legAmounts,
            padded.debits,
            ...outArgs,
            ...tail,
            sigs,
            run.authwitNonce,
          ),
          spends: true,
          credits: false,
          withdrawal: burn?.withdrawal,
          tokenOverride,
        }
      case "close":
      case "refund": {
        const slots =
          proposal.action === "refund"
            ? (await this.readSplitSlots(params, contract, this.sender)).totals
            : members.map(() => 0n)
        const pushes = inlinePushes(proposal.shares.map((share, i) => share + slots[i]!))
        return {
          pot,
          interaction: contract.methods.close!(
            ...roster,
            run.executor,
            action,
            padded.recipients,
            padded.legAmounts,
            padded.shares,
            proposal.slotsTotal,
            proposal.approvedActions ?? 0,
            ...outArgs,
            ...tail,
            pushes,
            MAX_SPLIT_MEMBERS,
            0n,
            0n,
            [Fr.ZERO, Fr.ZERO, Fr.ZERO, Fr.ZERO],
            sigs,
            run.authwitNonce,
          ),
          spends: proposal.legs.length > 0 || pushes.some(Boolean) || burn !== undefined,
          credits: true,
          withdrawal: burn?.withdrawal,
          tokenOverride,
        }
      }
      case "sweep": {
        const ended = await this.splitEnded(instance, pot.paylinkKeys)
        if (!ended) throw new Error("only a closed pot can be swept")
        const pushes = inlinePushes(proposal.shares)
        return {
          pot,
          interaction: contract.methods.sweep!(
            ...roster,
            run.executor,
            POT_ACTION_CODES[ended === "closed" ? "close" : "refund"],
            padded.recipients,
            padded.legAmounts,
            padded.shares,
            proposal.slotsTotal,
            proposal.approvedActions ?? 0,
            ...tail,
            pushes,
            sigs,
            run.authwitNonce,
          ),
          spends: proposal.legs.length > 0 || pushes.some(Boolean),
          credits: true,
        }
      }
      case "cancel":
        return {
          pot,
          interaction: contract.methods.cancel!(
            ...roster,
            run.executor,
            padded.supersedes,
            proposal.salt,
            proposal.validUntil,
            sigs,
            run.authwitNonce,
          ),
          spends: false,
          credits: false,
        }
    }
  }

  /**
   * The arrivals a run credits, none already credited. A close, refund or sweep credits the ones its
   * signers counted into `slotsTotal`. A pay credits each debited member's arrivals until their slot
   * covers the debit.
   */
  private async potRunCredits(
    params: PaylinkParams,
    proposal: PotProposal,
    contract: Contract,
    account: Account,
    arrivals: PotArrival[] | undefined,
  ): Promise<PotArrival[]> {
    const named = proposal.credits ?? (proposal.action === "pay" ? arrivals : undefined) ?? []
    if (named.length === 0 || proposal.action === "cancel") return []
    assert(this.splitSaves(params), "only a pot that saves credits arrivals")
    const credited = await this.creditedSplitArrivals(params, named)
    const open = named.filter((_, i) => !credited[i])
    if (proposal.action !== "pay") return open
    const { totals } = await this.readSplitSlots(params, contract, account)
    const covered = [...totals]
    return open.filter((arrival) => {
      const i = arrival.memberIndex
      if (covered[i]! >= (proposal.debits[i] ?? 0n)) return false
      covered[i] = covered[i]! + arrival.amount
      return true
    })
  }

  /**
   * Run an approved proposal from this account, with the members' signatures over it (see
   * `signPotProposal`): multisig pots need `threshold` of them, creator-only pots the creator's.
   * Credits go out first, then the run; a close, refund or sweep then pushes every credited slot to
   * its member in `followUps`. Resolves once the run is mined.
   */
  public async executePotProposal(
    params: PaylinkParams,
    proposal: PotProposal,
    signatures: PotMemberSignature[],
    options?: MethodOptions & PotExecuteOptions,
  ): Promise<PotExecution> {
    const run = await this.buildPotRun(params, proposal, signatures, {
      executor: this.sender.getAddress(),
      authwitNonce: Fr.ZERO,
      sponsored: false,
      outflow: options?.outflow,
    })
    const credits = await this.potRunCredits(
      params,
      proposal,
      run.pot.contract,
      this.sender,
      options?.arrivals,
    )
    const creditTxHashes =
      credits.length > 0
        ? await this.creditSplitArrivals(params, credits, { operationId: options?.operationId })
        : []
    const txHash = await this.sendPotCall(run, options)
    return {
      txHash,
      creditTxHashes,
      followUps: run.credits
        ? this.followUpPushes(params, { outflow: options?.outflow, tickets: options?.tickets })
        : Promise.resolve({ txHashes: [] }),
    }
  }

  /**
   * Sponsored twin of {@link executePotProposal}, under one signature: the account signs the run
   * first, inside the tap, and every other tx it sends (credits before, pushes after) needs none.
   * Nothing is sent if the signature is refused. A credit that fits rides the run's own batch.
   */
  public async executeSponsoredPotProposal(
    params: PaylinkParams,
    proposal: PotProposal,
    signatures: PotMemberSignature[],
    sponsor: PaylinkSponsorContext,
    options?: { operationId?: string } & PotExecuteOptions,
  ): Promise<PotExecution> {
    const account = this.asObsidionAccount()
    const run = await this.buildPotRun(params, proposal, signatures, {
      executor: account.getAddress(),
      authwitNonce: Fr.random(),
      sponsored: true,
      outflow: options?.outflow,
    })
    const authorization = await this.authorizePotCall(
      run.pot.instance,
      run.interaction,
      sponsor,
      options?.origin ?? "tap",
    )
    const sponsors = sponsorRun(sponsor)
    const credits = await this.potRunCredits(
      params,
      proposal,
      run.pot.contract,
      account,
      options?.arrivals,
    )
    const memberCount = this.splitRosterOf(params).members.length
    const inline =
      !run.spends &&
      credits.length > 0 &&
      credits.length <= maxPotCredits({ memberCount, sponsored: true }) &&
      estimatePotBatch(proposal, {
        memberCount,
        sponsored: true,
        credits: {
          arrivals: credits.length,
          slots: new Set(credits.map((a) => a.memberIndex)).size,
        },
      }).fits
    const creditTxHashes = inline
      ? []
      : await this.sendSponsoredCredits(params, credits, sponsors, options?.operationId)
    const txHash = await this.sendSponsoredEscrowBatch({
      sponsor: sponsors.next(),
      instance: run.pot.instance,
      interaction: run.interaction,
      authorization,
      preCalls: inline ? [this.creditCall(params, run.pot.contract, credits)] : undefined,
      escrowSpendKeys: run.spends ? run.pot.paylinkKeys : undefined,
      messagesFromEscrow: true,
      withdrawal: run.withdrawal,
      tokenOverride: run.tokenOverride,
      kind: run.withdrawal ? "withdraw" : "send",
      operationId: options?.operationId,
    })
    sponsors.landed()
    return {
      txHash,
      creditTxHashes,
      followUps: run.credits
        ? this.followUpPushes(params, {
            sponsor: sponsors.next(),
            outflow: options?.outflow,
            tickets: options?.tickets,
            operationId: options?.operationId,
          })
        : Promise.resolve({ txHashes: [] }),
    }
  }

  /** The pushes after a run. They never reject: the run has already landed. */
  private async followUpPushes(
    params: PaylinkParams,
    options: Parameters<PaylinkService["pushSplitCredits"]>[1],
  ): Promise<PotFollowUps> {
    try {
      return { txHashes: await this.pushSplitCredits(params, options) }
    } catch (error) {
      return { txHashes: [], error }
    }
  }

  /** Self-paid send of one pot call; resolves with its tx hash once mined. */
  private async sendPotCall(run: PotRun, options?: MethodOptions): Promise<string> {
    const { instance, paylinkKeys } = run.pot
    if (!run.spends) {
      const sent = this.sendAndWait(
        async () => ({ interaction: run.interaction }),
        ({ txHash }) => txHash,
        {
          sendOptions: {
            ...options?.sendOptions,
            from: this.sender.getAddress(),
            additionalScopes: [instance.address],
            sendMessagesAs: instance.address,
          },
          profile: options?.profile,
          operationId: options?.operationId,
          kind: options?.kind,
        },
      )
      return sent.txPromise
    }
    const { txPromise } = await this.submitEscrowSpend(
      instance,
      paylinkKeys,
      run.interaction,
      options,
      { withdrawal: run.withdrawal, tokenOverride: run.tokenOverride },
    )
    return (await txPromise).txHash
  }

  private sendPush(
    params: PaylinkParams,
    slots: number[],
    options: { sponsor?: PaylinkSponsorContext; operationId?: string; outflow?: PotOutflow },
  ): Promise<string> {
    const { operationId, outflow } = options
    return options.sponsor
      ? this.pushSponsoredSplitSlots(params, slots, options.sponsor, { operationId, outflow })
      : this.pushSplitSlots(params, slots, { operationId, outflow })
  }

  /**
   * Pay `slots` (roster indices) out to their own members, up to the per-tx cap each. A pot that
   * saves pays its zk-sUSDS, so it needs its `outflow`.
   */
  public async pushSplitSlots(
    params: PaylinkParams,
    slots: number[],
    options?: MethodOptions & { outflow?: PotOutflow },
  ): Promise<string> {
    const { interaction, pot } = await this.pushCall(params, slots)
    // Pushing only empty slots moves no tokens, so there is nothing for the TEE to attest.
    const { totals } = await this.readSplitSlots(params, pot.contract, this.sender)
    const spends = slots.some((i) => totals[i]! > 0n)
    const tokenOverride = await this.potTokenOverride(params, options?.outflow)
    return this.sendPotCall({ pot, interaction, spends, credits: false, tokenOverride }, options)
  }

  /** Sponsored twin of {@link pushSplitSlots}. */
  public async pushSponsoredSplitSlots(
    params: PaylinkParams,
    slots: number[],
    sponsor: PaylinkSponsorContext,
    options?: { operationId?: string; outflow?: PotOutflow },
  ): Promise<string> {
    const { interaction, pot } = await this.pushCall(params, slots)
    const { totals } = await this.readSplitSlots(params, pot.contract, this.asObsidionAccount())
    const spends = slots.some((i) => totals[i]! > 0n)
    return this.sendSponsoredEscrowBatch({
      sponsor,
      instance: pot.instance,
      interaction,
      escrowSpendKeys: spends ? pot.paylinkKeys : undefined,
      messagesFromEscrow: true,
      tokenOverride: spends ? await this.potTokenOverride(params, options?.outflow) : undefined,
      kind: "send",
      operationId: options?.operationId,
    })
  }

  private async pushCall(params: PaylinkParams, slots: number[]) {
    const memberCount = this.splitRosterOf(params).members.length
    assert(slots.length > 0, "nothing to push")
    assert(
      slots.every((i) => Number.isInteger(i) && i >= 0 && i < memberCount),
      "push outside the roster",
    )
    const pushes = Array.from({ length: MAX_SPLIT_MEMBERS }, (_, i) => slots.includes(i))
    const pot = await this.reconstructSplitContract(params)
    return {
      pot,
      interaction: pot.contract.methods.push!(...this.splitRosterArgs(params), pushes, Fr.random()),
    }
  }

  /**
   * Push every credited slot to its member, in as many txs as it takes (a slot over the per-tx cap
   * needs one push per cap). Any member may run it from a tap; no tx it sends is signed by the
   * account. `afterRefundDate` also pushes open slots, which the contract allows once the refund date
   * has passed. `arrivals` are credited first. A pot that saves pushes one slot per tx by `push_out`,
   * each to its owner's newest valid ticket; a slot with no such ticket, or under its minimum, goes
   * to its member as zk-sUSDS by `push`. A failed push is retried while the slots still change, since
   * other members push the same slots. Returns the tx hashes.
   */
  public async pushSplitCredits(
    params: PaylinkParams,
    options?: {
      sponsor?: PaylinkSponsorContext
      afterRefundDate?: boolean
      operationId?: string
      outflow?: PotOutflow
      tickets?: PotTicketSource
      arrivals?: PotArrival[]
    },
  ): Promise<string[]> {
    const memberCount = this.splitRosterOf(params).members.length
    const saves = this.splitSaves(params)
    const { contract } = await this.reconstructSplitContract(params)
    const account = options?.sponsor ? this.asObsidionAccount() : this.sender
    const batchSize = maxPotPushes({ memberCount, sponsored: Boolean(options?.sponsor), saves })
    assert(batchSize > 0, "a payout push does not fit one tx")
    const sponsors = options?.sponsor ? sponsorRun(options.sponsor) : undefined
    const txHashes: string[] = []
    if (options?.arrivals?.length) {
      const credited = await this.creditedSplitArrivals(params, options.arrivals)
      const open = options.arrivals.filter((_, i) => !credited[i])
      txHashes.push(
        ...(sponsors
          ? await this.sendSponsoredCredits(params, open, sponsors, options.operationId)
          : await this.creditSplitArrivals(params, open, { operationId: options.operationId })),
      )
    }
    const push = { operationId: options?.operationId, outflow: options?.outflow }
    let last = ""
    let failed: unknown
    for (let round = 0; round < PaylinkService.MAX_PUSH_ROUNDS; round++) {
      const { totals, closed } = await this.readSplitSlots(params, contract, account)
      const credits = totals.map((t, i) => (closed[i] || options?.afterRefundDate ? t : 0n))
      const state = credits.join(",")
      if (state === last) throw failed ?? new Error("a payout push left the pot unchanged")
      last = state
      const send = async (pushTx: (sponsor?: PaylinkSponsorContext) => Promise<string>) => {
        try {
          txHashes.push(await pushTx(sponsors?.next()))
          sponsors?.landed()
          failed = undefined
        } catch (error) {
          failed = error
        }
      }
      if (saves) {
        assert(options?.outflow, "a pot that saves needs its outflow")
        const ticketOf = (i: number) => (credits[i]! > 0n ? options.tickets?.(i) : undefined)
        const slot = credits.findIndex((credit, i) => {
          const ticket = ticketOf(i)
          return ticket !== undefined && capSplitShares(credit).paid >= ticket.minOut
        })
        if (slot >= 0) {
          await send((sponsor) =>
            this.pushOutSplitSlot(params, slot, ticketOf(slot)!, {
              outflow: options.outflow!,
              sponsor,
              operationId: options.operationId,
            }),
          )
          continue
        }
        const [batch] = planPotPushBatches(credits, batchSize)
        if (!batch) return txHashes
        await send((sponsor) => this.sendPush(params, batch, { ...push, sponsor }))
        continue
      }
      const [batch] = planPotPushBatches(credits, batchSize)
      if (!batch) return txHashes
      await send((sponsor) => this.sendPush(params, batch, { ...push, sponsor }))
    }
    throw new Error("payout pushes did not finish")
  }

  /**
   * Burn one slot of a pot that saves to its owner's payout ticket: up to the share cap, never under
   * the ticket's minimum. Checks the ticket against the owner's pot key, the outflow's executor and
   * the escrow it names before anything is proven. Returns the tx hash once mined.
   */
  public async pushOutSplitSlot(
    params: PaylinkParams,
    slot: number,
    ticket: PayoutTicket,
    options: { outflow: PotOutflow; sponsor?: PaylinkSponsorContext; operationId?: string },
  ): Promise<string> {
    assert(this.splitSaves(params), "only a pot that saves pushes out")
    const { members, signerPubkeys } = this.splitRosterOf(params)
    assert(Number.isInteger(slot) && slot >= 0 && slot < members.length, "push outside the roster")
    const pot = await this.reconstructSplitContract(params)
    const { contract, instance } = pot
    const account = options.sponsor ? this.asObsidionAccount() : this.sender
    const { totals } = await this.readSplitSlots(params, contract, account)
    const { paid } = capSplitShares(totals[slot]!)
    assert(paid > 0n, "the slot is empty")
    assert(paid >= ticket.minOut, "the slot is under the ticket's minimum")
    const { chainId, version } = await chainInfoFields(this.wallet)
    const problem = await payoutTicketProblem(ticket, {
      potAddress: instance.address,
      chainId,
      version,
      slot,
      pubkey: signerPubkeys[slot]!,
      l1Executor: EthAddress.fromString(options.outflow.sky.plainWithdrawalExecutor!),
      factory: ticket.destination.factory,
      dai: options.outflow.dai,
      now: BigInt(Math.floor(Date.now() / 1000)),
    })
    if (problem) throw new Error(`payout ticket: ${problem}`)
    const burn = await this.planPotBurn(
      params,
      instance.address,
      ticket.destination,
      paid,
      options.outflow,
    )
    assert(
      burn.leg.userPayloadHash.equals(ticket.userPayloadHash) &&
        burn.leg.l1Executor.equals(ticket.l1Executor),
      "the push differs from the ticket",
    )
    const interaction = contract.methods.push_out!(
      ...this.splitRosterArgs(params),
      slot,
      ticket.l1Executor,
      ticket.userPayloadHash,
      ticket.minOut,
      ticket.validUntil,
      burn.leg.meta,
      [...decodePotSignature(ticket.signature).toLimbFields()],
      Fr.random(),
    )
    const tokenOverride = await this.potTokenOverride(params, options.outflow)
    if (options.sponsor) {
      return this.sendSponsoredEscrowBatch({
        sponsor: options.sponsor,
        instance,
        interaction,
        escrowSpendKeys: pot.paylinkKeys,
        messagesFromEscrow: true,
        withdrawal: burn.withdrawal,
        tokenOverride,
        kind: "withdraw",
        operationId: options.operationId,
      })
    }
    const { txPromise } = await this.submitEscrowSpend(
      instance,
      pot.paylinkKeys,
      interaction,
      { operationId: options.operationId },
      { withdrawal: burn.withdrawal, tokenOverride },
    )
    return (await txPromise).txHash
  }

  /**
   * What a wallet scans the sUSDS portal for, and what a member's add deposits under: each member's
   * fixed arrival commitment and salt, in roster order.
   */
  // ─── Private donations ───────────────────────────────────────────────────────

  /**
   * Transaction 1 of a private donation: the donor's sponsored transfer of `amount` to the one-time
   * relay `secret` makes, with empty meta. Only this PXE holds the relay's keys. Resolves once mined,
   * so the relay's note is in a block when {@link releaseDonation} spends it.
   */
  public async fundDonationRelay(
    secret: Fr,
    amount: bigint,
    sponsor: PaylinkSponsorContext,
    options: { operationId?: string } = {},
  ): Promise<{ relay: AztecAddress; txHash: string }> {
    const { instance } = await this.registerDonationRelay(secret)
    const { txHash } = await this.tokenService.sendTokenSponsored(
      instance.address,
      amount.toString(),
      sponsor,
      {
        useRawAmount: true,
        userAccount: this.asObsidionAccount(),
        operationId: options.operationId,
      },
    )
    return { relay: instance.address, txHash }
  }

  /**
   * Transaction 2: the relay pays `pot` the `amount` it holds, tagged as the relay, with empty meta.
   * It carries no signature: the relay is both the token's caller and `from`. The pot's keys sit out
   * of this PXE meanwhile, so the payment opens a handshake every link holder finds.
   */
  public async releaseDonation(
    secret: Fr,
    pot: AztecAddress,
    amount: bigint,
    sponsor: PaylinkSponsorContext,
    options: { operationId?: string } = {},
  ): Promise<string> {
    const { instance, keys, artifact } = await this.registerDonationRelay(secret)
    const relay = Contract.at(instance.address, artifact, this.wallet)
    return withPaylinkKeysHidden(this.wallet, pot, () =>
      this.sendSponsoredEscrowBatch({
        sponsor,
        instance,
        interaction: relay.methods.donate!(this.tokenService.tokenAddress, pot, amount),
        escrowSpendKeys: keys,
        messagesFromEscrow: true,
        kind: "send",
        operationId: options.operationId,
      }),
    )
  }

  /** What the relay `secret` makes holds now: a donation whose first transaction landed holds its amount. */
  public async donationRelayBalance(secret: Fr): Promise<bigint> {
    const { instance } = await this.registerDonationRelay(secret)
    const token = await this.tokenService.getTokenContract()
    const { result } = await token.methods.balance_of!(instance.address).simulate({
      from: this.sender.getAddress(),
      additionalScopes: [instance.address],
    })
    return BigInt(result as bigint)
  }

  private async registerDonationRelay(secret: Fr) {
    const artifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.donationRelay,
    )
    const { instance, keys } = await deriveDonationRelay(secret, artifact)
    await registerPaylinkContractWithKeys({
      wallet: this.wallet,
      instance,
      artifact,
      keyMaterial: keys,
    })
    // The donor's transfer tags the relay's note as the donor; this lets this PXE find it.
    await registerEscrowTagSecret({
      wallet: this.wallet,
      escrow: instance.address,
      secret: await computeEscrowTagSecret({
        instance,
        keyMaterial: keys,
        creator: this.sender.getAddress(),
      }),
    })
    return { instance, keys, artifact }
  }

  /** A pot's instance and keys from its link alone; `token` stands in when the link names none. */
  public static async splitFromLink(
    params: PaylinkParams,
    artifact: ContractArtifact,
    token: AztecAddress,
  ): Promise<{ instance: ContractInstanceWithAddress; keys: PaylinkKeyMaterial }> {
    const { members, signerPubkeys } = PaylinkService.splitRoster(params)
    const keys = await derivePaylinkKeys({
      secretKey: params.secret,
      fallbackKeyHash: params.fallbackKeyHash,
    })
    const instance = await getContractInstanceFromInstantiationParams(artifact, {
      salt: new Fr(0n),
      publicKeys: keys.publicKeys,
      immutablesHash: computeSplitImmutablesHash(
        members,
        signerPubkeys,
        packSplitConfigData(PaylinkService.splitConfig(params)),
        params.potToken ?? token,
        params.potArrivalPortal ?? EthAddress.ZERO,
      ),
    })
    assertLinkClass(params, instance)
    return { instance, keys }
  }

  /**
   * A saving pot's address and arrival commitments from its link alone, for a reader with no wallet:
   * every add is a public portal deposit under one of these commitments.
   */
  public static async splitArrivalView(
    params: PaylinkParams,
    artifact: ContractArtifact,
  ): Promise<{ pot: AztecAddress; commitments: Fr[] }> {
    const token = params.potToken
    const portal = params.potArrivalPortal
    assert(token && portal && !portal.isZero(), "only a pot that saves takes arrivals")
    const { members } = PaylinkService.splitRoster(params)
    const { instance, keys } = await PaylinkService.splitFromLink(params, artifact, token)
    const nhkApp = await computeAppNullifierHidingKey(
      deriveMasterNullifierHidingSecretKey(keys.secretKey),
      instance.address,
    )
    const commitments = await Promise.all(
      members.map((_, i) => potArrivalCommitment(nhkApp, i, instance.address)),
    )
    return { pot: instance.address, commitments }
  }

  public async splitArrivalCommitments(
    params: PaylinkParams,
  ): Promise<{ pot: AztecAddress; commitments: Fr[]; salts: Fr[] }> {
    assert(this.splitSaves(params), "only a pot that saves takes arrivals")
    const { instance, paylinkKeys } = await this.reconstructSplitContract(params)
    const nhkApp = await this.potNhkApp(instance, paylinkKeys)
    const memberCount = this.splitRosterOf(params).members.length
    const commitments = await Promise.all(
      Array.from({ length: memberCount }, (_, i) =>
        potArrivalCommitment(nhkApp, i, instance.address),
      ),
    )
    const salts = Array.from({ length: memberCount }, (_, i) => potArrivalSalt(nhkApp, i))
    return { pot: instance.address, commitments, salts }
  }

  /** Which arrivals the pot has already credited, read off their arrival nullifiers. */
  public async creditedSplitArrivals(
    params: PaylinkParams,
    arrivals: PotArrival[],
  ): Promise<boolean[]> {
    if (arrivals.length === 0) return []
    const { instance, paylinkKeys } = await this.reconstructSplitContract(params)
    const nhkApp = await this.potNhkApp(instance, paylinkKeys)
    const portal = {
      l1Portal: this.splitArrivalPortalOf(params),
      l1ChainId: BigInt(params.chainId),
      l2Portal: this.splitTokenOf(params),
      rollupVersion: BigInt(params.rollupVersion),
    }
    const nullifiers = await Promise.all(
      arrivals.map(async (arrival) =>
        potArrivalNullifier(
          await potArrivalMessageHash(portal, { nhkApp, pot: instance.address, arrival }),
          nhkApp,
        ),
      ),
    )
    return this.potNullifiersExist(instance.address, nullifiers)
  }

  /**
   * Park arrivals as deposits to the pot, so the token lets the pot spend them. Free utility calls;
   * one already parked counts as parked. Fails for an arrival whose message has not reached L2.
   */
  public async parkSplitArrivals(params: PaylinkParams, arrivals: PotArrival[]): Promise<void> {
    if (arrivals.length === 0) return
    const { instance, paylinkKeys } = await this.reconstructSplitContract(params)
    const nhkApp = await this.potNhkApp(instance, paylinkKeys)
    const token = await this.tokenAt(this.splitTokenOf(params))
    for (const arrival of arrivals) {
      try {
        await token.methods.store_deposit!(
          new Fr(arrival.leafIndex),
          arrival.amount,
          instance.address,
          potArrivalSalt(nhkApp, arrival.memberIndex),
        ).simulate({ from: instance.address })
      } catch (error) {
        if (!isAlreadyClaimedDepositError(error)) throw error
      }
    }
  }

  /** One `credit` call over at most `POT_CREDIT_BATCH` arrivals. */
  private creditCall(
    params: PaylinkParams,
    contract: Contract,
    arrivals: PotArrival[],
  ): ContractFunctionInteraction {
    const memberCount = this.splitRosterOf(params).members.length
    assert(
      arrivals.every((a) => a.memberIndex >= 0 && a.memberIndex < memberCount),
      "arrival outside the roster",
    )
    const padded = padPotCredits(arrivals)
    return contract.methods.credit!(
      ...this.splitRosterArgs(params),
      padded.memberIndex,
      padded.leafIndex,
      padded.amount,
    )
  }

  /** Sponsored credits, `maxPotCredits` per tx. No account call: `credit` takes no caller. */
  private async sendSponsoredCredits(
    params: PaylinkParams,
    arrivals: PotArrival[],
    sponsors: SponsorRun,
    operationId?: string,
  ): Promise<string[]> {
    if (arrivals.length === 0) return []
    assert(this.splitSaves(params), "only a pot that saves takes arrivals")
    const size = maxPotCredits({
      memberCount: this.splitRosterOf(params).members.length,
      sponsored: true,
    })
    assert(size > 0, "a credit does not fit one tx")
    const { contract, instance } = await this.reconstructSplitContract(params)
    const txHashes: string[] = []
    for (const batch of planPotCreditBatches(arrivals, size)) {
      txHashes.push(
        await this.sendSponsoredEscrowBatch({
          sponsor: sponsors.next(),
          instance,
          interaction: this.creditCall(params, contract, batch),
          messagesFromEscrow: true,
          kind: "send",
          operationId,
        }),
      )
      sponsors.landed()
    }
    return txHashes
  }

  /**
   * Credit arrivals to their members' slots, `POT_CREDIT_BATCH` per call at most. No authwit: each
   * arrival only ever reaches the slot whose salt it carries. Sponsored, no tx carries an account
   * call. Returns the tx hashes.
   */
  public async creditSplitArrivals(
    params: PaylinkParams,
    arrivals: PotArrival[],
    options?: { sponsor?: PaylinkSponsorContext; operationId?: string },
  ): Promise<string[]> {
    assert(this.splitSaves(params), "only a pot that saves takes arrivals")
    if (options?.sponsor) {
      return this.sendSponsoredCredits(
        params,
        arrivals,
        sponsorRun(options.sponsor),
        options.operationId,
      )
    }
    const { contract, instance } = await this.reconstructSplitContract(params)
    const txHashes: string[] = []
    for (const batch of planPotCreditBatches(arrivals, POT_CREDIT_BATCH)) {
      const interaction = this.creditCall(params, contract, batch)
      const sent = this.sendAndWait(
        async () => ({ interaction }),
        ({ txHash }) => txHash,
        {
          sendOptions: {
            from: this.sender.getAddress(),
            additionalScopes: [instance.address],
            sendMessagesAs: instance.address,
          },
          operationId: options?.operationId,
        },
      )
      txHashes.push(await sent.txPromise)
    }
    return txHashes
  }

  private static readonly MAX_PUSH_ROUNDS = 40

  /**
   * Shared claim-pipeline submit for every pot spend. Messages go out as the escrow: a recipient's
   * PXE scans the escrow's tags, not the executor's. Deposits parked to the pot are spendable
   * through the pot's own deposit resolver.
   */
  private async submitEscrowSpend(
    instance: ContractInstanceWithAddress,
    paylinkKeys: PaylinkKeyMaterial,
    interaction: ContractFunctionInteraction,
    options?: MethodOptions,
    extra?: {
      withdrawal?: PotWithdrawal
      tokenOverride?: Parameters<typeof preparePaylinkClaimSubmit>[0]["tokenOverride"]
    },
  ) {
    const submitContext = this.buildClaimSubmitContext({
      paylinkInstance: instance,
      paylinkKeys,
      feePaymentMethod: options?.sendOptions?.fee?.paymentMethod,
    })
    const { initFn, buildResult, sendOptions } = await preparePaylinkClaimSubmit({
      wallet: this.wallet,
      node: this.wallet.node,
      interaction,
      batchSender: this.sender.getAddress(),
      submitContext,
      options,
      teeUnsignedInteractions: extra?.withdrawal?.broadcasts,
      withdrawal: extra?.withdrawal,
      resolveDepositSpendMetadata: makePaylinkDepositSpendMetadataResolver(instance, paylinkKeys),
      tokenOverride: extra?.tokenOverride,
    })
    return this.sendAndWait(initFn, buildResult, {
      sendOptions: { ...sendOptions, sendMessagesAs: instance.address },
      profile: options?.profile,
      operationId: options?.operationId,
      kind: options?.kind,
    })
  }

  // ── ClaimFPC-sponsored split legs ────────────────────────────────────────────
  // Same NO_FROM batch shape as the direct/email sponsored legs. The `#[authorize_once]` entrypoints
  // (fund, pay, close, sweep, cancel) consume the member's FPC-caller authwit over the escrow call;
  // `fund` also the escrow-caller authwit for the token pull. `credit`, `push` and `push_out` take no
  // caller, so their batches carry no account call and need no signature.

  /** Sponsored `fund` — the member's contribution, pulled via the escrow-caller authwit. */
  public async fundSponsoredSplitLink(
    params: PaylinkParams,
    amount: bigint,
    sponsor: PaylinkSponsorContext,
    options?: {
      operationId?: string
      /** A pot that saves pulls zk-sUSDS from the member's Savings balance: the Savings enclave. */
      teeSigner?: TeeSigner
      origin?: SigningOrigin
    },
  ): Promise<string> {
    assert(amount > 0n, "amount must be greater than 0")
    const roster = this.splitRosterArgs(params)
    const { contract, instance } = await this.reconstructSplitContract(params)
    const user = this.asObsidionAccount().getAddress()
    const transferNonce = Fr.random()
    let tokenOverride: { tokenContract: Contract; teeSigner: TeeSigner } | undefined
    if (this.splitSaves(params)) {
      assert(options?.teeSigner, "a pot that saves is funded through the Savings enclave")
      tokenOverride = {
        tokenContract: await this.tokenAt(this.splitTokenOf(params)),
        teeSigner: options.teeSigner,
      }
    }
    const interaction = contract.methods.fund!(...roster, user, amount, Fr.random(), transferNonce)
    const authorization = await this.authorizePotCall(
      instance,
      interaction,
      sponsor,
      options?.origin ?? "tap",
      { amount, nonce: transferNonce, tokenContract: tokenOverride?.tokenContract },
    )
    return this.sendSponsoredEscrowBatch({
      sponsor,
      instance,
      interaction,
      authorization,
      pullAmount: amount,
      tokenOverride,
      kind: "paylink-create",
      operationId: options?.operationId,
    })
  }

  /**
   * The member's one signature over a signed pot call: its FPC-caller intent, plus for `fund` the
   * escrow-caller intent of the token pull.
   */
  private async authorizePotCall(
    instance: ContractInstanceWithAddress,
    interaction: ContractFunctionInteraction,
    sponsor: PaylinkSponsorContext,
    origin: SigningOrigin,
    pull?: { amount: bigint; nonce: Fr; tokenContract?: Contract },
  ): Promise<SponsoredBatchAuthorization> {
    assertUserTap(origin)
    const account = this.asObsidionAccount()
    const user = account.getAddress()
    const { chainId, version } = await chainInfoFields(this.wallet)
    const intentHashes: Fr[] = [
      await computeAuthWitMessageHash(
        { caller: sponsor.fpcAddress, action: interaction },
        { chainId, version },
      ),
    ]
    if (pull) {
      const token = pull.tokenContract ?? (await this.tokenService.getTokenContract())
      const transfer = token.methods.transfer!(
        user,
        instance.address,
        pull.amount,
        emptyTransferMeta(),
        pull.nonce,
      )
      intentHashes.push(
        await computeAuthWitMessageHash(
          { caller: instance.address, action: transfer },
          { chainId, version },
        ),
      )
    }
    return authorizeSponsoredBatch(
      this.wallet,
      this.contractService,
      sponsor,
      user,
      account.getAuthProvider(),
      intentHashes,
      { chainId, version },
      origin,
    )
  }

  /**
   * The shared NO_FROM ClaimFPC batch for one split escrow call. A signed call carries the
   * `authorization` {@link authorizePotCall} made; a call that takes no caller carries none, so no
   * account call rides it. Token-moving legs are TEE-attested, with spend metadata routed by leg:
   * the account's own resolvers for a funding pull, the pot's for a pot spend (its own notes and
   * deposits parked to it). Note-only legs are a plain batch, which `preCalls` may lead.
   */
  private async sendSponsoredEscrowBatch(args: {
    sponsor: PaylinkSponsorContext
    instance: ContractInstanceWithAddress
    interaction: ContractFunctionInteraction
    authorization?: SponsoredBatchAuthorization
    /** Pot calls ahead of `interaction` in a plain batch. */
    preCalls?: ContractFunctionInteraction[]
    pullAmount?: bigint
    escrowSpendKeys?: PaylinkKeyMaterial
    /** Tag this batch's notes as the escrow — required on any leg paying someone other than the
     * caller, since only the escrow's tags are shared with every roster member. */
    messagesFromEscrow?: boolean
    /** A burn the call makes, and the broadcasts that release it. */
    withdrawal?: PotWithdrawal
    /** Another token than the wallet's (a pot's zk-sUSDS) and the enclave that attests it. */
    tokenOverride?: { tokenContract: Contract; teeSigner: TeeSigner }
    kind: "paylink-create" | "paylink-claim" | "paylink-refund" | "send" | "withdraw"
    operationId?: string
  }): Promise<string> {
    const messageSender = args.messagesFromEscrow ? args.instance.address : undefined
    const account = this.asObsidionAccount()
    const user = account.getAddress()
    const token = await this.tokenService.getTokenContract()
    const fpcArtifact = await registerSponsorFpc(this.wallet, args.sponsor)
    const authorized = args.authorization
    assert(
      args.pullAmount === undefined || authorized !== undefined,
      "a funding pull needs the account's signature",
    )

    // A note-only leg moves no tokens, so there is nothing for the TEE to attest — it rides the
    // plain ClaimFPC batch. The TEE wrap below is for the legs whose token accounting the TEE must
    // sign: the funding pull and the pot spends.
    const teeAttested = args.pullAmount !== undefined || args.escrowSpendKeys !== undefined
    assert(!teeAttested || !args.preCalls?.length, "only a plain batch leads with pot calls")
    if (!teeAttested) {
      const potCalls = await Promise.all(
        [...(args.preCalls ?? []), args.interaction].map(
          async (interaction) => (await interaction.request()).calls[0]!,
        ),
      )
      const potWitness = await contractClassWitness(args.instance)
      const common = {
        fpcAddress: args.sponsor.fpcAddress,
        fpcArtifact,
        railId: args.sponsor.railId,
        policy: args.sponsor.policy,
        user,
        innerCalls: [...(authorized ? [authorized.accountCall.call] : []), ...potCalls],
        classWitnesses: [
          ...(authorized ? [authorized.accountCall.classWitness] : []),
          ...potCalls.map(() => potWitness),
        ],
        intentHashes: authorized?.intentHashes,
        combinedAuthWitness: authorized?.combinedAuthWitness,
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
        benchmarkFlow: args.kind === "send" || args.kind === "withdraw" ? "send" : args.kind,
      },
      {
        fpcAddress: args.sponsor.fpcAddress,
        fpcArtifact,
        railId: args.sponsor.railId,
        policy: args.sponsor.policy,
        user,
        tokenContract: args.tokenOverride?.tokenContract ?? token,
        signer: args.tokenOverride?.teeSigner ?? this.getTeeSigner(),
        operations: [
          {
            kind: "outerCall",
            interaction: args.interaction,
            additionalScopes: [args.instance.address],
            withdrawals: args.withdrawal ? [args.withdrawal.declared] : undefined,
          },
        ],
        buildOperationCall,
        // A pot spend nullifies the escrow's own notes (anchored on each note's creation tx) and
        // may consume deposits parked to it; a funding pull spends the account's.
        resolveSpendMetadata: args.escrowSpendKeys
          ? makePaylinkSpendMetadataResolver(args.instance, undefined, args.escrowSpendKeys)
          : await account.makeSpendMetadataResolver(),
        resolveDepositSpendMetadata: args.escrowSpendKeys
          ? makePaylinkDepositSpendMetadataResolver(args.instance, args.escrowSpendKeys)
          : args.pullAmount !== undefined
          ? await account.makeDepositSpendMetadataResolver()
          : undefined,
        operationClassWitnesses: [await contractClassWitness(args.instance)],
        ...authorized,
        gate: args.sponsor.subscribe?.gate,
        teeUnsignedInteractions: args.withdrawal?.broadcasts,
        plainWithdrawal: args.withdrawal?.plainWithdrawal,
        expectedWithdrawalAmount: args.withdrawal?.declared.amount,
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
   * The on-chain view of a split link: config, how it ended, each slot, contributions, unpushed
   * payouts, and the pot's balance of its token. Signatures are off-chain (XMTP-gossiped) and
   * not part of this view.
   */
  public async getSplitLinkStatus(
    params: PaylinkParams,
    account: Account = this.sender,
  ): Promise<SplitLinkStatus> {
    const { contract, instance, paylinkKeys } = await this.reconstructSplitContract(params)
    const scopes = { from: account.getAddress(), additionalScopes: [contract.address] }
    const { mode, threshold, memberCount, expiresAt } = this.splitConfigOf(params)
    const token = this.splitTokenOf(params)

    const ended = await this.splitEnded(instance, paylinkKeys)
    const { totals, closed } = await this.readSplitSlots(params, contract, account)
    const [, , actions] = (await contract.methods.view_state!().simulate(scopes)).result as [
      boolean,
      bigint,
      bigint,
    ]

    const tokenContract = this.splitSaves(params)
      ? await this.tokenAt(token)
      : await this.tokenService.getTokenContract()
    const held = BigInt(
      (await tokenContract.methods.balance_of!(contract.address).simulate(scopes)).result as bigint,
    )

    const contributions: SplitLinkStatus["contributions"] = []
    for (let page = 0; ; page++) {
      const sim = await contract.methods.view_contributions!(page).simulate(scopes)
      const [indices, amounts, limitReached] = sim.result as [bigint[], bigint[], boolean]
      // Zero-amount rows are padding: a contribution always carries amount > 0.
      for (let i = 0; i < amounts.length; i++) {
        if (BigInt(amounts[i] ?? 0n) !== 0n) {
          contributions.push({ memberIndex: Number(indices[i]), amount: BigInt(amounts[i]!) })
        }
      }
      if (!limitReached) break
    }

    return {
      memberCount,
      mode,
      threshold,
      expiresAt,
      tokenAddress: token.toString(),
      arrivalPortal: this.splitArrivalPortalOf(params).toString(),
      ended,
      settled: ended !== null,
      slots: totals,
      potTotal: totals.reduce((sum, t) => sum + t, 0n),
      held,
      contributions,
      pendingPayouts: totals.flatMap((amount, memberIndex) =>
        closed[memberIndex] && amount > 0n ? [{ memberIndex, amount }] : [],
      ),
      approvedActions: Number(actions),
    }
  }
}

/**
 * The sponsor across one tap's txs: the first tx that lands takes the rail's subscription, the
 * later ones ride it.
 */
interface SponsorRun {
  next(): PaylinkSponsorContext
  landed(): void
}

function sponsorRun(sponsor: PaylinkSponsorContext): SponsorRun {
  let subscribed = sponsor.subscribe === undefined
  return {
    next: () => (subscribed ? { ...sponsor, subscribe: undefined } : sponsor),
    landed: () => {
      subscribed = true
    },
  }
}

/** One pot call and what its send needs. */
interface PotRun {
  pot: {
    contract: Contract
    instance: ContractInstanceWithAddress
    paylinkKeys: PaylinkKeyMaterial
  }
  interaction: ContractFunctionInteraction
  /** Moves pot tokens, so the send is TEE-attested. */
  spends: boolean
  /** Leaves credited slots to push. */
  credits: boolean
  withdrawal?: PotWithdrawal
  tokenOverride?: { tokenContract: Contract; teeSigner: TeeSigner }
}

/** A burn a pot call makes: what it declares, where it settles, and the broadcasts that release it. */
interface PotWithdrawal {
  declared: PlainWithdrawalOperation
  plainWithdrawal: PlannedPayout["plainWithdrawal"]
  broadcasts: ContractFunctionInteraction[]
}

/** Refuse to run an out leg whose replanned burn differs from what the members signed. */
function assertSignedOutMove(
  signed: PotOutLeg,
  planned: { l1Executor: EthAddress; userPayloadHash: Fr; meta: Fr[] },
): void {
  if (
    !signed.l1Executor.equals(planned.l1Executor) ||
    !signed.userPayloadHash.equals(planned.userPayloadHash) ||
    !computePotMetaHash(signed.meta).equals(computePotMetaHash(planned.meta))
  ) {
    throw new Error("the payout differs from what the members approved")
  }
}

/** The all-zero withdraw meta an entrypoint takes with no out leg. */
function zeroWithdrawMeta(): Fr[] {
  return Array.from({ length: WITHDRAW_META_LEN }, () => Fr.ZERO)
}
