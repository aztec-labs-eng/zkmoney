import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { FunctionCall } from "@aztec-labs/stdlib/abi"
import { TxHash, TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"
import { broadcastL1Operation } from "@obsidion/app-client/broadcaster_calls.js"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import {
  L1OperationCondition,
  type BroadcastL1Operation,
} from "@obsidion/l1-contracts/l1_operation_calldata.js"
import type {
  FrozenMigrationFundingBatch,
  FrozenRefundKind,
  MigrationFundingBatch,
  MigrationSavedOperation,
  OxideEnvTuple,
} from "@obsidion/core/types"
import type { ErrorCode } from "@obsidion/core/errors"
import { keccak256, parseAbi, toHex, type Address, type Hex } from "viem"
import { sameAddress } from "../../oxide/address.js"
import { OxideSipaIntent, sipaFactoryOf } from "../sipa/sipaGeneration.js"
import type {
  MetadataMigrationSource,
  MetadataMigrationServiceOptions,
  MigrationSendGate,
  MigrationSourceQuote,
  SubmittedFundsState,
} from "./MetadataMigrationService.js"
import type { ObsidionAccount } from "../../obsidion/alpha/account/ObsidionAccount.js"
import type { TokenService } from "../token/TokenService.js"
import { buildClaimSponsorPayload } from "../../feePaymentMethod/claimFpc/claimSponsoredCall.js"
import { claimFpcSponsoredFee } from "../../feePaymentMethod/claimFpc/gas/claimFpcBatchGas.js"
import {
  ApprovalNeededError,
  ApprovalSavedError,
  MigrationHaltedError,
  StalePlanError,
} from "./metadataMigration.js"
import {
  migrationDirectAnnouncementCalls,
  migrationDirectCommitment,
  migrationSipaCoordinates,
  type MigrationDestinationContext,
} from "./migrationDeposit.js"

/** What a migration source reads and pays on the destination, and where it keeps its batches. */
export interface MetadataMigrationSourceOptions
  extends Omit<MigrationDestinationContext, "node" | "recipient" | "recoveryAccount"> {
  wallet: MetadataMigrationServiceOptions["wallet"]
  account: ObsidionAccount
  /** The registered OxideAccount; it recovers every migration SIPA. */
  owner: Address
  source: { tuple: OxideEnvTuple; tokenService: TokenService }
  /** The destination token, which the source route must deliver to. */
  tokenService: TokenService
  registered: MetadataMigrationServiceOptions["registered"]
  /** front-core owns persistence; the controller holds the account-scoped lock. */
  batches: {
    get(id: string): Promise<MigrationFundingBatch | undefined>
    set(id: string, batch: MigrationFundingBatch): Promise<void>
  }
}

export interface FrozenRefundCandidate {
  /** The portal refund nullifier. */
  id: string
  amount: string
  kind: FrozenRefundKind
  /** The escrow an `escrow-note` belongs to. */
  owner?: string
  /** A deposit's Inbox leaf index, which names it on L1. */
  leafIndex?: string
}

export interface FrozenRefundSelection {
  kind: FrozenRefundKind
  ids: string[]
}

export interface FrozenRefundCandidates {
  maxNotesPerBatch: number
  /** The portal's per-refund amount cap. */
  maxBatchAmount: bigint
  candidates: FrozenRefundCandidate[]
  /** Raw amount in deposits the portal refunds once their L1 block is final. */
  waiting?: bigint
}

/**
 * The destination's migration route for one source portal, from its migration feature. A refund on it names the
 * `MigrationExecutor`, which deposits the refund straight into the destination portal under a recipient commitment.
 * Its L1 operation targets the `MigrationSubsidy`, which pays the relayer in `payoutToken`. The relayer tip is 0.
 */
export interface MigrationExecutorRoute {
  executor: Address
  subsidy: Address
  payoutToken: Address
  /** The old portal: the subsidy forwards the refund calldata to it unchanged. */
  sourcePortal: Address
  /** The new portal the executor deposits into. */
  destinationPortal: Address
  /**
   * The destination's operation executor, which runs the relayer's L1 operations. The subsidy pays
   * only a caller with the code hash it was deployed with.
   */
  operationExecutor: Address
}

/**
 * Where a refund pays. A commitment: the destination's migration executor deposits it, which is how
 * a migration moves frozen funds. An address: the source's plain withdrawal executor pays it on
 * L1, as a self-refund to the user's own address does.
 */
export type FrozenRefundRecipient = Address | { recipientCommitment: Hex }

/** A deposit a refund returns, by its Inbox leaf index and its amount. */
export interface RefundedDeposit {
  leafIndex: string
  amount: string
}

/** The deposits among `candidates` that `ids` select. */
export function refundedDeposits(
  candidates: readonly FrozenRefundCandidate[],
  ids: readonly string[],
): RefundedDeposit[] {
  const picked = new Set(ids)
  return candidates.flatMap((c) =>
    picked.has(c.id) && c.leafIndex !== undefined
      ? [{ leafIndex: c.leafIndex, amount: c.amount }]
      : [],
  )
}

/** The code for one of oxide's `canMigrate` reasons; the wallet's catalog words it. */
export function migrationSubsidyCode(reason: string): ErrorCode {
  if (reason.includes("not frozen")) return "migration.sourceOpen"
  if (reason.includes("below the subsidy minimum")) return "migration.amountBelowMinimum"
  if (reason.includes("price feed")) return "migration.priceStale"
  if (reason.includes("balance")) return "migration.subsidyLow"
  if (reason.includes("pays nothing")) return "migration.subsidyPaused"
  return "migration.subsidyUnavailable"
}

/**
 * The migration subsidy would not pay the relayer of this refund now, so no relayer is expected to
 * run it. `reasons` are oxide's raw `canMigrate` reasons, which the error message joins; `codes`
 * are their codes. It can clear by itself, for example when the price feed updates.
 */
export class MigrationSubsidyNotReadyError extends Error {
  readonly codes: ErrorCode[]

  constructor(readonly reasons: string[]) {
    super(reasons.join("; "))
    this.codes = [...new Set(reasons.map(migrationSubsidyCode))]
    this.name = "MigrationSubsidyNotReadyError"
  }
}

/** Implemented inside the source generation. No source Aztec objects cross this boundary. */
export interface FrozenMigrationRuntime {
  /** Pins the source account, chain, portal, asset, executor and proof generation. */
  identity: string
  /**
   * The destination's migration route for this source. A migration needs it; a runtime without it
   * can only refund to an address.
   */
  readonly migration?: MigrationExecutorRoute
  /** Validate the source deployment, freeze state, and destination funding asset on chain. */
  validate(destinationAsset: Address): Promise<void>
  /**
   * Fresh source data of the kinds this runtime refunds, excluding nullifiers already refunded on
   * L1. Errors must propagate. `fresh` re-reads what the runtime may memoize between calls.
   */
  candidates(opts?: { fresh?: boolean }): Promise<FrozenRefundCandidates>
  /**
   * Prove this exact selection. The runtime validates recipient, tip, and source spentness. A
   * commitment refunds through the migration route with tip 0; an address through the source's
   * plain withdrawal executor.
   */
  build(
    selection: FrozenRefundSelection,
    recipient: FrozenRefundRecipient,
    relayerTip: bigint,
  ): Promise<{
    amount: bigint
    operation: BroadcastL1Operation
  }>
  /** Positive on-chain refund evidence for every selected identifier. */
  refunded(ids: string[]): Promise<boolean>
  /**
   * Throws {@link MigrationSubsidyNotReadyError} unless a fresh read shows that the route's subsidy
   * pays the relayer of this refund. Called right before a commitment refund is broadcast.
   */
  assertMigrationReady?(selection: FrozenRefundSelection, amount: bigint): Promise<void>
  /** The least one commitment refund must move for the route's subsidy to pay. */
  minimumMigratedAmount?(opts?: { fresh?: boolean }): Promise<bigint>
}

/** The covering note subset is searched exactly over this many of the largest notes. */
const EXACT_COVER_NOTES = 16

type Note = { id: string; amount: bigint }

const largestFirst = (a: Note, b: Note) =>
  a.amount === b.amount ? (a.id < b.id ? -1 : 1) : a.amount > b.amount ? -1 : 1

/** One batch per escrow: its largest notes within the count and amount caps. */
function escrowBatches(candidates: FrozenRefundCandidate[], maxCount: number, cap: bigint) {
  const byOwner = new Map<string, Note[]>()
  for (const c of candidates) {
    if (c.kind !== "escrow-note") continue
    const notes = byOwner.get(c.owner!) ?? []
    notes.push({ id: c.id, amount: BigInt(c.amount) })
    byOwner.set(c.owner!, notes)
  }
  return [...byOwner.values()].map((notes) => {
    const ids: string[] = []
    let amount = 0n
    for (const note of notes.sort(largestFirst)) {
      if (ids.length === maxCount) break
      if (amount + note.amount > cap) continue
      ids.push(note.id)
      amount += note.amount
    }
    return { kind: "escrow-note" as const, ids, amount }
  })
}

/** The smallest-total subset of `notes` (largest first) reaching `need` within the count and amount caps. */
function coverNotes(notes: Note[], need: bigint, maxCount: number, cap: bigint) {
  const pool = notes.slice(0, EXACT_COVER_NOTES)
  const suffix = pool.map((_, i) => pool.slice(i).reduce((sum, n) => sum + n.amount, 0n))
  let best: Note[] | undefined
  let bestSum = 0n
  const chosen: Note[] = []
  const visit = (i: number, sum: bigint) => {
    if (sum >= need) {
      if (!best || sum < bestSum || (sum === bestSum && chosen.length < best.length)) {
        best = [...chosen]
        bestSum = sum
      }
      return
    }
    if (i === pool.length || chosen.length === maxCount || sum + suffix[i]! < need) return
    if (best && sum >= bestSum) return
    const note = pool[i]!
    if (sum + note.amount <= cap) {
      chosen.push(note)
      visit(i + 1, sum + note.amount)
      chosen.pop()
    }
    visit(i + 1, sum)
  }
  visit(0, 0n)
  return best
}

/**
 * The next refund batch that moves at least `minimumAmount`, or none.
 *
 * A deposit is refunded alone, and a payment link's escrow on its own once no deposit clears the
 * minimum: a link's refund asks no approval, so it never holds back one. The account's notes take the
 * covering subset with the smallest total, so later batches stay affordable, then the smallest
 * remaining notes ride along up to the caps. This is a heuristic, not an optimal partition: whatever
 * no batch can take is a stranded residual.
 */
export function selectFrozenBatch(o: {
  candidates: FrozenRefundCandidate[]
  maxNotesPerBatch: number
  maxBatchAmount: bigint
  minimumAmount: bigint
}): { kind: FrozenRefundKind; ids: string[]; amount: bigint } | undefined {
  if (
    !Number.isSafeInteger(o.maxNotesPerBatch) ||
    o.maxNotesPerBatch < 1 ||
    o.maxBatchAmount <= 0n ||
    o.minimumAmount <= 0n
  ) {
    throw new Error("Invalid frozen-source batch limit or minimum")
  }
  const ids = new Set<string>()
  for (const c of o.candidates) {
    if (BigInt(c.amount) <= 0n || ids.has(c.id) || (c.kind === "escrow-note" && !c.owner))
      throw new Error("Invalid frozen-source candidate")
    ids.add(c.id)
  }
  const need = o.minimumAmount
  const notes = o.candidates
    .filter((c) => c.kind === "note")
    .map((c) => ({ id: c.id, amount: BigInt(c.amount) }))
    .sort(largestFirst)
  const cover = coverNotes(notes, need, o.maxNotesPerBatch, o.maxBatchAmount)
  if (cover) {
    let amount = cover.reduce((sum, n) => sum + n.amount, 0n)
    const batch = cover.map((n) => n.id)
    for (const note of [...notes].reverse()) {
      if (batch.length === o.maxNotesPerBatch) break
      if (batch.includes(note.id) || amount + note.amount > o.maxBatchAmount) continue
      batch.push(note.id)
      amount += note.amount
    }
    return { kind: "note", ids: batch, amount }
  }
  const largest = (batches: Array<{ kind: FrozenRefundKind; ids: string[]; amount: bigint }>) =>
    batches
      .filter((batch) => batch.amount >= need && batch.amount <= o.maxBatchAmount)
      .sort((a, b) =>
        largestFirst({ id: a.ids[0]!, amount: a.amount }, { id: b.ids[0]!, amount: b.amount }),
      )[0]
  return (
    largest(
      o.candidates
        .filter((c) => c.kind === "frozen-deposit" || c.kind === "unprocessed-deposit")
        .map((c) => ({ kind: c.kind, ids: [c.id], amount: BigInt(c.amount) })),
    ) ?? largest(escrowBatches(o.candidates, o.maxNotesPerBatch, o.maxBatchAmount))
  )
}

/** A payment link's refund is signed by the link's fallback key, so it asks the user nothing. */
const asksApproval = (kind?: FrozenRefundKind) => kind !== "escrow-note"

type Options = Pick<
  MetadataMigrationSourceOptions,
  | "client"
  | "wallet"
  | "destination"
  | "selfResolver"
  | "token"
  | "broadcaster"
  | "registered"
  | "owner"
  | "batches"
> & {
  /** Must carry the destination's migration route for the source. */
  runtime: FrozenMigrationRuntime
  destinationAsset: Address
  /**
   * The total that the deposit rail has claimed from the direct deposits under
   * `recipientCommitment` on the destination, in raw units. The rail finds and records those
   * deposits itself. A batch settles only once this total reaches the batch's amount: the
   * commitment is public, so a smaller deposit from another sender does not settle it. Without
   * it, no batch settles.
   */
  directDepositClaimed?(recipientCommitment: Hex): Promise<bigint>
  /**
   * The coordinates of every direct batch that the account saved in any run, planned or sent. A
   * new batch never takes them, so two runs of the account (for example DAI and sUSDS) never
   * deposit under the same commitment. It must read no chain.
   */
  reservedCoordinates?(): Promise<{ day: number; nonce: number }[]>
  /**
   * Runs `step` with a signer that throws {@link ApprovalSavedError} once it saved an approval, so
   * every batch is approved before any is proven. Without it, each batch is approved as it is proven.
   */
  approvalPass?<T>(step: () => Promise<T>): Promise<T>
  /** The current pass only saves approvals: it proves nothing. */
  approvalsOnly?(): boolean
}

const TX_AMOUNT_CAP_ABI = parseAbi(["function TX_AMOUNT_CAP() view returns (uint256)"])

/**
 * How long a sent batch may wait with its refund nullifier unspent before the wallet sends its
 * broadcast again. A batch pays the relayer only through the migration subsidy, and the relayer
 * drops an operation that it cannot run at a profit once the operation is older than its pending
 * age, for example while the subsidy pot is empty or its price feed is stale. A new send of the same
 * broadcast gives the relayer the operation again.
 */
export const MIGRATION_RESEND_AFTER_MS = 2 * 60 * 60 * 1000

/** The most times a batch's broadcast is sent again. */
export const MAX_MIGRATION_RESENDS = 3

/** The most times a batch's announcement is sent alone. */
export const MAX_MIGRATION_ANNOUNCEMENTS = 5

type CarrierState = "pending" | "failed" | "included"
type SponsorGate = (
  step: (operationId?: string, sent?: (txHash: string) => Promise<void>) => Promise<void>,
) => Promise<void>

type Receipt = { status?: TxStatus; executionResult?: TxExecutionResult }

/**
 * A carrier's state from its receipt. A dropped carrier never landed; a reverted one broadcast
 * nothing.
 */
function carrierState(receipt: Receipt): CarrierState {
  if (receipt.status === TxStatus.DROPPED || receipt.executionResult === TxExecutionResult.REVERTED)
    return "failed"
  return receipt.executionResult === undefined ? "pending" : "included"
}

/** Whether a transaction succeeded in a block that is on L1. A proposed block can still be dropped. */
function onL1(receipt: Receipt): boolean {
  return (
    receipt.executionResult === TxExecutionResult.SUCCESS &&
    (receipt.status === TxStatus.CHECKPOINTED ||
      receipt.status === TxStatus.PROVEN ||
      receipt.status === TxStatus.FINALIZED)
  )
}

/** `operation` in the form a batch record saves. */
export function saveOperation(operation: BroadcastL1Operation): MigrationSavedOperation {
  const { kind, token, recipient } = operation.condition
  return {
    target: operation.target.toString() as `0x${string}`,
    payoutToken: operation.payoutToken.toString() as `0x${string}`,
    calldata: `0x${operation.calldata.toString("hex")}`,
    condition: {
      kind,
      token: token.toString() as `0x${string}`,
      recipient: recipient.toString() as `0x${string}`,
    },
  }
}

/** The operation a batch record saved, byte for byte. */
export function savedOperation(saved: MigrationSavedOperation): BroadcastL1Operation {
  return {
    target: EthAddress.fromString(saved.target),
    payoutToken: EthAddress.fromString(saved.payoutToken),
    calldata: Buffer.from(saved.calldata.slice(2), "hex"),
    condition: L1OperationCondition.decode(
      saved.condition.kind,
      EthAddress.fromString(saved.condition.token),
      EthAddress.fromString(saved.condition.recipient),
    ),
  }
}

/**
 * A frozen source's funds, moved only through the destination's migration executor. Each batch is a
 * direct deposit into the destination portal under a recipient commitment, with no SIPA and no
 * relayer tip: the route's subsidy pays the relayer. Frozen funds are released only by broadcasts on
 * the destination; no old-L2 transaction. The source moves only funds and never funds a metadata
 * update.
 */
export class FrozenMetadataMigrationSource implements MetadataMigrationSource {
  readonly identity: string
  /** A frozen source moves only funds. */
  readonly fundsOnly = true
  private readonly route: MigrationExecutorRoute
  private prepared = new Map<string, Awaited<ReturnType<FrozenMigrationRuntime["build"]>>>()

  constructor(private readonly o: Options) {
    if (!o.runtime.migration)
      throw new Error(
        "A frozen source moves funds only through the destination's migration executor, and the destination publishes no migration feature for it",
      )
    this.route = o.runtime.migration
    this.identity = keccak256(
      toHex(
        JSON.stringify({
          source: o.runtime.identity,
          destination: [
            o.destination.portal,
            sipaFactoryOf(o.destination.generation, OxideSipaIntent.Deposit),
            String(o.destination.rollupVersion),
            o.destinationAsset,
            o.registered.user.toString(),
          ],
        }),
      ),
    )
  }

  /** What the commitment and its announcement derive from. */
  private get account(): Pick<
    MigrationDestinationContext,
    "selfResolver" | "token" | "recipient" | "recoveryAccount"
  > {
    const o = this.o
    return {
      selfResolver: o.selfResolver,
      token: o.token,
      recipient: o.registered.user,
      recoveryAccount: o.owner,
    }
  }

  /** The least a batch moves: the subsidy's minimum migrated amount, and at least 1. */
  private async batchMinimum(): Promise<bigint> {
    const least = (await this.o.runtime.minimumMigratedAmount?.()) ?? 0n
    return least > 0n ? least : 1n
  }

  private destinationCap?: Promise<bigint>

  /**
   * The runtime's candidates and limits. The refund deposits into the destination portal in the same
   * call, so a batch also stays within that portal's per-transaction cap, read once. Its rate limit
   * changes over time and stays a retry.
   */
  private async candidates(opts?: { fresh?: boolean }): Promise<FrozenRefundCandidates> {
    const read = await this.o.runtime.candidates(opts)
    if (!this.destinationCap) {
      const pending = this.o.client.readContract({
        address: this.route.destinationPortal,
        abi: TX_AMOUNT_CAP_ABI,
        functionName: "TX_AMOUNT_CAP",
      })
      pending.catch(() => {
        if (this.destinationCap === pending) this.destinationCap = undefined
      })
      this.destinationCap = pending
    }
    const cap = await this.destinationCap
    return { ...read, maxBatchAmount: cap < read.maxBatchAmount ? cap : read.maxBatchAmount }
  }

  /** What the source can refund, read against a validated deployment. */
  private async inventory(fresh = false) {
    await this.o.runtime.validate(this.o.destinationAsset)
    return this.candidates({ fresh })
  }

  /**
   * Frozen while it holds funds to move, or while the run has a sent batch: a run prepared again
   * after it sent every batch still follows them to the end.
   */
  async state(): Promise<"frozen" | "empty"> {
    if ((await this.inventory()).candidates.length) return "frozen"
    return (await this.sentAny()) ? "frozen" : "empty"
  }

  /** Whether the run saved a batch it sent and did not abandon. */
  private async sentAny(): Promise<boolean> {
    for (let index = 0; ; index++) {
      const batch = await this.o.batches.get(`remaining-${index}`)
      if (!batch) return false
      if (!batch.abandoned && batch.broadcastTx) return true
    }
  }

  /** Whether one batch moves at least the subsidy's minimum. */
  async movable(fresh = false): Promise<boolean> {
    const candidates = await this.inventory(fresh)
    return !!selectFrozenBatch({ ...candidates, minimumAmount: await this.batchMinimum() })
  }

  /** Everything the source holds for the account, dust and waiting deposits included. */
  async holdings(): Promise<bigint> {
    const { candidates, waiting = 0n } = await this.inventory(true)
    return candidates.reduce((sum, c) => sum + BigInt(c.amount), waiting)
  }

  /**
   * Nothing more arrives for a batch: it is received, or it is sent and the rail has claimed at
   * least its amount under its commitment. A batch pays no fee, so its deposit is its amount. The
   * rail records the executor's portal deposit itself, so the claim is the only signal and no L1
   * read is made here.
   */
  private async settled(batch: MigrationFundingBatch): Promise<boolean> {
    if (batch.received) return true
    if (!batch.broadcastTx || !batch.direct || !this.o.directDepositClaimed) return false
    const claimed = await this.o.directDepositClaimed(batch.direct.recipientCommitment)
    return claimed >= BigInt(batch.amount)
  }

  private async allSettled(): Promise<boolean> {
    for (const { batch } of await this.remaining()) if (!(await this.settled(batch))) return false
    return true
  }

  private receipt(hash: string) {
    return this.o.wallet.node.getTxReceipt(TxHash.fromString(hash))
  }

  /**
   * Every sent batch's announcement is on L1, in its carrier or in the transaction that carried it
   * alone. Saves each one it finds there.
   */
  private async allAnnounced(): Promise<boolean> {
    for (const { id, batch } of await this.remaining()) {
      if (!batch.broadcastTx || batch.announced) continue
      let landed = onL1(await this.receipt(batch.broadcastTx))
      if (!landed && batch.announcementTx) landed = onL1(await this.receipt(batch.announcementTx))
      if (!landed) return false
      await this.o.batches.set(id, { ...batch, announced: true })
    }
    return true
  }

  /** Every batch a run takes, chosen as recovery chooses them, by the subsidy's minimum. */
  async quote(): Promise<MigrationSourceQuote> {
    const { candidates, waiting = 0n, ...limits } = await this.inventory()
    const minimumAmount = await this.batchMinimum()
    let left = candidates
    let movable = 0n
    let batches = 0
    let approvals = 0
    for (;;) {
      const batch = selectFrozenBatch({ ...limits, candidates: left, minimumAmount })
      if (!batch) break
      movable += batch.amount
      batches++
      if (asksApproval(batch.kind)) approvals++
      left = left.filter((c) => !batch.ids.includes(c.id))
    }
    const stranded = left.reduce((sum, c) => sum + BigInt(c.amount), 0n)
    return { movable, stranded, waiting, batches, approvals }
  }

  /** Keys a proof by what it commits to, so a batch stored under another id reuses it. */
  private proofKey(recipientCommitment: Hex, kind: FrozenRefundKind, selection: string[]) {
    return keccak256(
      toHex(JSON.stringify([this.identity, recipientCommitment.toLowerCase(), kind, selection])),
    )
  }

  private async read(id: string, recipient?: string): Promise<FrozenMigrationFundingBatch> {
    const batch = await this.o.batches.get(id)
    if (
      !batch ||
      batch.binding !== this.identity ||
      !batch.direct ||
      !batch.sourceSelection?.length ||
      !sameAddress(batch.recipient, batch.direct.recipientCommitment) ||
      (recipient && !sameAddress(batch.recipient, recipient)) ||
      BigInt(batch.amount) <= 0n
    ) {
      throw new StalePlanError("Stored frozen batch does not match this migration")
    }
    return batch as FrozenMigrationFundingBatch
  }

  /**
   * The commitment a batch deposits under, re-derived from its coordinates. Throws `StalePlanError`
   * when the batch is not on the current route, and halts when its coordinates no longer derive it.
   */
  private async directRecipient(
    batch: MigrationFundingBatch,
  ): Promise<{ recipientCommitment: Hex }> {
    const direct = batch.direct!
    if (!this.onRoute(batch))
      throw new StalePlanError("Stored frozen batch does not match the migration route")
    const { recipientCommitment } = await migrationDirectCommitment(
      this.account,
      direct.day,
      direct.nonce,
    )
    if (!sameAddress(recipientCommitment, direct.recipientCommitment))
      throw new MigrationHaltedError("recipient", "Direct deposit commitment changed")
    return { recipientCommitment }
  }

  /** Whether a batch names the current route's executor and subsidy. */
  private onRoute(batch: MigrationFundingBatch): boolean {
    const direct = batch.direct
    return (
      !!direct &&
      sameAddress(direct.executor ?? "", this.route.executor) &&
      sameAddress(direct.subsidy, this.route.subsidy)
    )
  }

  /** Rebuild from source data and verify the batch still deposits under `recipient`, its commitment. */
  async restore(id: string, recipient: Address) {
    const batch = await this.read(id, recipient)
    const kind = batch.sourceKind ?? "note"
    const ids = batch.sourceSelection!
    const target = await this.directRecipient(batch)
    await this.o.runtime.validate(this.o.destinationAsset)
    if (await this.o.runtime.refunded(ids))
      throw new StalePlanError("The selected frozen batch has already been refunded")
    // A cached proof must not bypass fresh spentness checks when only part of a selection was
    // refunded elsewhere. The aggregate refunded() check above proves only that ALL were spent.
    const { candidates, maxNotesPerBatch, maxBatchAmount } = await this.candidates()
    const available = new Map(
      candidates.filter((c) => c.kind === kind).map((c) => [c.id, BigInt(c.amount)]),
    )
    if (
      ids.length > (kind === "note" || kind === "escrow-note" ? maxNotesPerBatch : 1) ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !available.has(id))
    ) {
      throw new StalePlanError("A selected source candidate is no longer refundable")
    }
    const amount = ids.reduce((sum, id) => sum + available.get(id)!, 0n)
    if (amount !== BigInt(batch.amount) || amount > maxBatchAmount)
      throw new StalePlanError("Restored source selection amount changed")
    const key = this.proofKey(target.recipientCommitment, kind, ids)
    const built = this.prepared.get(key) ?? (await this.o.runtime.build({ kind, ids }, target, 0n))
    if (built.amount !== BigInt(batch.amount))
      throw new Error("Restored source proof amount changed")
    await this.validateOperation(built.operation)
    this.prepared.set(key, built)
    return {
      netAmount: built.amount,
      operation: built.operation,
      asksApproval: asksApproval(kind),
    }
  }

  /** Throws unless `operation` calls the route's subsidy and pays out in the route's token. */
  private assertOperationOnRoute(operation: BroadcastL1Operation) {
    if (!sameAddress(operation.target.toString(), this.route.subsidy))
      throw new Error("The refund's operation does not call the route's migration subsidy")
    if (!sameAddress(operation.payoutToken.toString(), this.route.payoutToken))
      throw new Error("The refund's operation does not pay out in the route's payout token")
  }

  /**
   * Verify the refund against the deployed source portal and verifier before consuming destination
   * sponsorship. The operation must call the route's subsidy in its payout token. The migration
   * subsidy accepts only the operation executor as caller, so the refund is checked against the old
   * portal it forwards to unchanged. eth_call discards all effects.
   */
  private async validateOperation(operation: BroadcastL1Operation) {
    this.assertOperationOnRoute(operation)
    await this.o.client.call({
      account: this.o.owner,
      to: this.route.sourcePortal,
      data: `0x${operation.calldata.toString("hex")}`,
    })
  }

  /** Every saved `remaining-N` still in play, in order; an abandoned one is skipped. */
  private async remaining(): Promise<{ id: string; batch: FrozenMigrationFundingBatch }[]> {
    const out: { id: string; batch: FrozenMigrationFundingBatch }[] = []
    for (let index = 0; ; index++) {
      const id = `remaining-${index}`
      const batch = await this.o.batches.get(id)
      if (!batch) return out
      if (!batch.abandoned) out.push({ id, batch: await this.read(id) })
    }
  }

  private async ownsDeposit(batch: MigrationFundingBatch): Promise<boolean> {
    const direct = batch.direct
    if (!direct) return false
    const derived = await migrationDirectCommitment(this.account, direct.day, direct.nonce)
    return sameAddress(derived.recipientCommitment, direct.recipientCommitment)
  }

  /** A batch sent under other deployments, bound to these only if the account still derives its deposit. */
  private async rebound(batch: MigrationFundingBatch): Promise<MigrationFundingBatch> {
    if (!(await this.ownsDeposit(batch)))
      throw new MigrationHaltedError("recipient", "Direct deposit commitment changed")
    return { ...batch, binding: this.identity }
  }

  private async nextIndex() {
    for (let index = 0; ; index++)
      if (!(await this.o.batches.get(`remaining-${index}`))) return index
  }

  /**
   * Plan every batch and prove it. Each batch's selection, coordinates and commitment are saved
   * before its approval; the batches still to approve go first, so a refused prompt never waits
   * behind proofs that ask nothing. With an `approvalPass`, every approval comes before any proof.
   * Re-running it resumes: saved batches keep their ids, coordinates and commitments, and only
   * funds no saved batch covers are planned anew. The minimum is the subsidy's, read fresh. New
   * coordinates avoid every saved batch of this run, `reserved`, and the coordinates that the
   * account's other runs saved (the `reservedCoordinates` option).
   */
  async prepareRemaining(
    opts: {
      /** Coordinates another SIPA of this migration already uses. */
      reserved?: { day: number; nonce: number }[]
      signal?: AbortSignal
      onApproval?: (approved: number, total: number) => Promise<void>
    } = {},
  ): Promise<void> {
    const o = this.o
    const route = this.route
    await o.runtime.validate(o.destinationAsset)
    const { candidates, waiting: _, ...limits } = await this.candidates()
    const available = new Map(candidates.map((c) => [c.id, BigInt(c.amount)]))
    // The subsidy's floor read now: its owner can raise it.
    await o.runtime.minimumMigratedAmount?.({ fresh: true })
    const minimumAmount = await this.batchMinimum()
    // An unsent batch planned for other deployments is planned again for these. A sent one is bound
    // to these, so the run follows it to the end and never plans its funds again.
    for (let index = 0; ; index++) {
      const id = `remaining-${index}`
      const batch = await o.batches.get(id)
      if (!batch) break
      if (batch.abandoned || batch.binding === this.identity) continue
      await o.batches.set(
        id,
        batch.broadcastTx ? await this.rebound(batch) : { ...batch, abandoned: true },
      )
    }
    // An unsent batch whose selection lost an id, or that is not on the current route, or that is
    // below the subsidy's floor now, is planned again. A sent batch stays: its refund is valid on
    // chain.
    // TODO: A sent batch whose feature the manifest has since replaced keeps its ids covered here,
    // and it is never sent again (see `resendDue`). There is no plan to replace a feature now.
    // Handle this case if a migration feature is ever updated.
    const saved: { id: string; batch: FrozenMigrationFundingBatch }[] = []
    for (const entry of await this.remaining()) {
      const ids = entry.batch.sourceSelection!
      const holds =
        ids.every((id) => available.has(id)) &&
        ids.reduce((sum, id) => sum + available.get(id)!, 0n) === BigInt(entry.batch.amount) &&
        this.onRoute(entry.batch) &&
        BigInt(entry.batch.amount) >= minimumAmount
      if (entry.batch.broadcastTx || holds) saved.push(entry)
      else await o.batches.set(entry.id, { ...entry.batch, abandoned: true })
    }
    const covered = new Set(saved.flatMap(({ batch }) => batch.sourceSelection!))
    let left = candidates.filter((c) => !covered.has(c.id))
    const taken: { day: number; nonce: number }[] = [
      ...saved.map(({ batch }) => batch.direct),
      ...(opts.reserved ?? []),
      ...((await o.reservedCoordinates?.()) ?? []),
    ]
    const open = saved.filter(({ batch }) => !batch.broadcastTx)
    let index = await this.nextIndex()
    for (;;) {
      const selected = selectFrozenBatch({ ...limits, candidates: left, minimumAmount })
      if (!selected) break
      left = left.filter((c) => !selected.ids.includes(c.id))
      const coordinates = migrationSipaCoordinates(Date.now(), taken)
      taken.push(coordinates)
      const { recipientCommitment } = await migrationDirectCommitment(
        this.account,
        coordinates.day,
        coordinates.nonce,
      )
      const batch: FrozenMigrationFundingBatch = {
        binding: this.identity,
        hashBeforeSend: true,
        recipient: recipientCommitment,
        amount: String(selected.amount),
        exitFee: "0",
        depositFee: "0",
        sourceSelection: selected.ids,
        sourceKind: selected.kind,
        fromBlock: String(await o.client.getBlockNumber()),
        createdAt: Date.now(),
        direct: {
          executor: route.executor,
          subsidy: route.subsidy,
          ...coordinates,
          recipientCommitment,
        },
      }
      const id = `remaining-${index++}`
      await o.batches.set(id, batch)
      open.push({ id, batch })
    }
    const toApprove = (batch: MigrationFundingBatch) =>
      asksApproval(batch.sourceKind) && !batch.approved
    const order = [
      ...open.filter(({ batch }) => toApprove(batch)),
      ...open.filter(({ batch }) => !toApprove(batch)),
    ]
    let approved = open.filter(
      ({ batch }) => asksApproval(batch.sourceKind) && batch.approved,
    ).length
    let total = open.filter(({ batch }) => asksApproval(batch.sourceKind)).length
    await opts.onApproval?.(approved, total)
    // Its funds moved while it was prepared: the next plan covers what is left of them.
    const abandon = async (entry: (typeof order)[number]) => {
      entry.batch = { ...entry.batch, abandoned: true }
      await o.batches.set(entry.id, entry.batch)
      if (asksApproval(entry.batch.sourceKind)) {
        if (entry.batch.approved) approved--
        total--
      }
      await opts.onApproval?.(approved, total)
    }
    const { approvalPass } = o
    if (approvalPass) {
      for (const entry of order.filter(({ batch }) => toApprove(batch))) {
        opts.signal?.throwIfAborted()
        try {
          await approvalPass(() => this.restore(entry.id, entry.batch.recipient as Address))
        } catch (error) {
          if (error instanceof StalePlanError) {
            await abandon(entry)
            continue
          }
          if (!(error instanceof ApprovalSavedError)) throw error
        }
        entry.batch = { ...entry.batch, approved: true }
        await o.batches.set(entry.id, entry.batch)
        approved++
        await opts.onApproval?.(approved, total)
      }
    }
    if (o.approvalsOnly?.()) return
    for (const entry of order) {
      if (entry.batch.abandoned) continue
      opts.signal?.throwIfAborted()
      try {
        await this.restore(entry.id, entry.batch.recipient as Address)
      } catch (error) {
        if (!(error instanceof StalePlanError)) throw error
        await abandon(entry)
        continue
      }
      if (!entry.batch.approved) {
        entry.batch = { ...entry.batch, approved: true }
        await o.batches.set(entry.id, entry.batch)
        if (asksApproval(entry.batch.sourceKind)) approved++
      }
      await opts.onApproval?.(approved, total)
    }
  }

  /**
   * Send every planned, unsent batch, one after another: each sponsored send waits for inclusion,
   * since the next spends the subscription note it re-inserts. A send never waits for a refund on
   * L1. Proofs come from memory or a rebuild from saved approvals; this never plans a batch. A sent
   * batch whose carrier failed, or whose refund has not executed in time, is sent again; see
   * {@link resendDue}. A failed carrier never holds up the batches after it. Each send runs inside
   * `gate`.
   */
  async recoverRemaining(signal?: AbortSignal, gate?: MigrationSendGate): Promise<void> {
    // L1 refund evidence first: a refunded batch's carrier is not sent again.
    await this.reconcileBatches()
    await this.resendDueBatches(signal, true, gate)
    await this.assertNoNewFunds()
    for (const { id, batch } of await this.remaining()) {
      if (batch.broadcastTx) {
        // A transaction not yet included may still spend the note the next send needs, even once
        // its batch is refunded: wait for it.
        const { carrier, announcement } = await this.sentStates(batch)
        if (carrier === "pending" || announcement === "pending") return
        continue
      }
      signal?.throwIfAborted()
      const carrier = await this.carrier(id, batch)
      const { state } = await this.send(
        id,
        batch,
        carrier.calls,
        signal,
        { sentAt: Date.now(), operation: carrier.operation },
        gate,
      )
      if (state === "pending") return
    }
    await this.reconcileRemaining(signal, gate)
  }

  /**
   * Whether a sent batch's broadcast is sent again: its carrier `failed`, or its refund has not
   * executed {@link MIGRATION_RESEND_AFTER_MS} after its last send. Either way it is sent again
   * fewer than {@link MAX_MIGRATION_RESENDS} times. A batch whose route changed is never sent again
   * here.
   */
  private resendDue(batch: MigrationFundingBatch, failed: boolean): boolean {
    if (batch.refunded || batch.received || !batch.broadcastTx || !batch.direct) return false
    // TODO: A batch sent under a feature that the manifest has since replaced is never sent again
    // here, and `prepareRemaining` never plans its funds again. There is no plan to replace a
    // feature now. Handle this case if a migration feature is ever updated.
    if (!this.onRoute(batch)) return false
    if ((batch.resends ?? 0) >= MAX_MIGRATION_RESENDS) return false
    if (failed) return true
    const last = batch.resentAt ?? batch.sentAt
    return last !== undefined && Date.now() - last >= MIGRATION_RESEND_AFTER_MS
  }

  /** The states of a sent batch's carrier and, until it is announced, of its lone announcement. */
  private async sentStates(
    batch: MigrationFundingBatch,
  ): Promise<{ carrier: CarrierState; announcement?: CarrierState }> {
    return {
      carrier: carrierState(await this.receipt(batch.broadcastTx!)),
      ...(batch.announcementTx && !batch.announced
        ? { announcement: carrierState(await this.receipt(batch.announcementTx)) }
        : {}),
    }
  }

  /**
   * Send again, in order, each sent batch that {@link resendDue} selects, and a failed one again at
   * once while it has sends left. Call it after the reconcile, which marks a batch whose refund
   * nullifier is spent. A refunded batch whose carrier failed gets its announcement alone, sent
   * again while it fails, up to {@link MAX_MIGRATION_ANNOUNCEMENTS} times: the relayer runs a refund
   * from a block that can still be dropped, and the carrier is not sent again. It sends nothing
   * while any of these transactions is not yet included, a refunded batch's too, since a send now
   * may spend the note that one needs. `rebuild` lets a batch sent before operations were saved
   * prove its operation again; without it, such a batch is not sent again. Without `rebuild`, or
   * once a failed carrier has no send left, a subsidy that would not pay stops the pass with no
   * error, and a later pass tries again. Returns whether a failed carrier, whose refund never ran,
   * or a refunded batch's announcement is never sent again.
   */
  private async resendDueBatches(
    signal: AbortSignal | undefined,
    rebuild: boolean,
    gate: MigrationSendGate | undefined,
    observed?: { id: string; batch: MigrationFundingBatch }[],
  ): Promise<boolean> {
    const sent = observed ?? (await this.remaining()).filter(({ batch }) => batch.broadcastTx)
    const exhausted = (batch: MigrationFundingBatch, state: CarrierState) =>
      state === "failed" && !batch.refunded && !batch.received && !this.resendDue(batch, true)
    const states: Awaited<ReturnType<FrozenMetadataMigrationSource["sentStates"]>>[] = []
    let stuck = false
    for (const { batch } of sent) {
      const read = await this.sentStates(batch)
      if (read.carrier === "pending" || read.announcement === "pending") return false
      states.push(read)
      stuck ||= exhausted(batch, read.carrier)
    }
    for (const [i, { id, batch: first }] of sent.entries()) {
      if (observed && !this.onRoute(first)) continue
      let batch: MigrationFundingBatch = first
      let state = states[i]!.carrier
      const submit: SponsorGate | undefined = observed
        ? (step) =>
            (gate ?? ((run) => run()))(async (...args) => {
              const live = await this.o.batches.get(id)
              if (
                !live ||
                live.abandoned ||
                !this.onRoute(live) ||
                live.broadcastTx !== batch.broadcastTx ||
                live.announcementTx !== batch.announcementTx
              )
                return
              const observed = { ...live }
              if (
                (await this.observeBatch(id, observed)) === "repair" &&
                !!observed.refunded === !!batch.refunded &&
                carrierState(await this.receipt(live.broadcastTx!)) === state
              ) {
                await step(...args)
              }
            })
        : gate
      while (this.resendDue(batch, state === "failed") && (rebuild || batch.operation)) {
        signal?.throwIfAborted()
        let carrier
        try {
          carrier = await this.carrier(id, batch)
        } catch (error) {
          // Refunded or no longer refundable since the reconcile: nothing to send again.
          if (error instanceof StalePlanError) break
          if ((!rebuild || stuck) && error instanceof MigrationSubsidyNotReadyError) return stuck
          throw error
        }
        ;({ batch, state } = await this.send(
          id,
          batch,
          carrier.calls,
          signal,
          {
            resends: (batch.resends ?? 0) + 1,
            resentAt: Date.now(),
            operation: carrier.operation,
          },
          submit,
        ))
        if (state === "pending") return false
      }
      stuck ||= exhausted(batch, state)
      const unannounced =
        !batch.announced &&
        state === "failed" &&
        (batch.refunded || batch.received) &&
        states[i]!.announcement !== "included"
      if (!unannounced) continue
      if ((batch.announcements ?? 0) >= MAX_MIGRATION_ANNOUNCEMENTS) {
        stuck = true
        continue
      }
      signal?.throwIfAborted()
      if ((await this.announce(id, batch, signal, submit)) === "pending") return false
    }
    return stuck
  }

  /**
   * Sends a batch's carrier under recurring sponsorship and saves its hash with `update`. Returns
   * the saved batch and its carrier's state.
   */
  private async send(
    id: string,
    batch: MigrationFundingBatch,
    innerCalls: FunctionCall[],
    signal: AbortSignal | undefined,
    update: Partial<MigrationFundingBatch>,
    gate?: SponsorGate,
  ): Promise<{ batch: MigrationFundingBatch; state: CarrierState }> {
    let saved = batch
    const save = async (hash: string) => {
      const next = { ...batch, ...update, broadcastTx: hash }
      await this.o.batches.set(id, next)
      saved = next
    }
    return { state: await this.sponsored(innerCalls, signal, save, gate), batch: saved }
  }

  /** Sends a batch's announcement alone and saves its hash. Returns the transaction's state. */
  private async announce(
    id: string,
    batch: MigrationFundingBatch,
    signal: AbortSignal | undefined,
    gate: SponsorGate | undefined,
  ): Promise<CarrierState> {
    const { day, nonce, recipientCommitment } = batch.direct!
    const save = (hash: string) =>
      this.o.batches.set(id, {
        ...batch,
        announcementTx: hash,
        announcements: (batch.announcements ?? 0) + 1,
      })
    return this.sponsored(
      await migrationDirectAnnouncementCalls(this.account, day, nonce, recipientCommitment),
      signal,
      save,
      gate,
    )
  }

  /**
   * Sends `innerCalls` under recurring sponsorship. `save` persists the transaction's hash before
   * it is submitted. The send and the save run inside `gate`, as the operation that `gate` names.
   * Returns the transaction's state: a send that fails once its hash is saved is read from its
   * receipt, not thrown.
   */
  private async sponsored(
    innerCalls: FunctionCall[],
    signal: AbortSignal | undefined,
    save: (hash: string) => Promise<void>,
    gate: SponsorGate = (step) => step(),
  ): Promise<CarrierState> {
    const o = this.o
    const payload = await buildClaimSponsorPayload({ ...o.registered, innerCalls })
    let sent = undefined as string | undefined
    try {
      await gate(async (operationId, opSent) => {
        // A send cancelled while it waited its turn never starts.
        signal?.throwIfAborted()
        await o.wallet.sendTx(payload, {
          from: NO_FROM,
          sendMessagesAs: o.registered.user,
          additionalScopes: [o.registered.user],
          fee: claimFpcSponsoredFee(o.registered.policy, innerCalls),
          operationId,
          onTxHash: async (hash) => {
            signal?.throwIfAborted()
            await save(hash)
            sent = hash
            // The batch holds the hash, so the operation is safe to reload over.
            await opSent?.(hash)
          },
        })
      })
    } catch (error) {
      if (!sent || signal?.aborted) throw error
      const receipt = await this.receipt(sent)
      signal?.throwIfAborted()
      return carrierState(receipt)
    }
    return sent ? "included" : "pending"
  }

  /**
   * A batch's carrier, sent once a fresh read shows the subsidy pays its relayer: the deposit's
   * announcement to the account on L2, then the refund's broadcast, in one transaction. No SIPA
   * exists; the announcement lets any device of the account find the deposit by its commitment and
   * claim it. A re-send carries the same announcement, with the same salt, and the operation saved
   * at the first send byte for byte, so the relayer sees the same operation id; a batch sent before
   * operations were saved is rebuilt instead. Returns the calls and the operation to save.
   */
  private async carrier(id: string, batch: MigrationFundingBatch) {
    const operation = batch.operation
      ? savedOperation(batch.operation)
      : (await this.restore(id, batch.recipient as Address)).operation
    this.assertOperationOnRoute(operation)
    await this.o.runtime.assertMigrationReady?.(
      { kind: batch.sourceKind ?? "note", ids: batch.sourceSelection! },
      BigInt(batch.amount),
    )
    const { day, nonce, recipientCommitment } = batch.direct!
    return {
      calls: [
        ...(await migrationDirectAnnouncementCalls(this.account, day, nonce, recipientCommitment)),
        ...(await broadcastL1Operation(this.o.broadcaster, operation).request()).calls,
      ],
      operation: saveOperation(operation),
    }
  }

  /**
   * Bring every sent batch up to date from chain evidence, then send again each broadcast that is
   * due ({@link resendDue}), byte for byte as first sent, and the announcement of each refunded
   * batch whose carrier failed. A re-send asks no approval: a batch with no saved operation is not
   * sent again here. A failed carrier or announcement with no send left stops the run for the user.
   * Funds that reach the source once every batch settled wait for the user's approval. A cancelled
   * `signal` stops it before a send records a new hash. Each send runs inside `gate`.
   */
  async reconcileRemaining(signal?: AbortSignal, gate?: MigrationSendGate): Promise<void> {
    await this.reconcileBatches()
    if (await this.resendDueBatches(signal, false, gate))
      throw new MigrationHaltedError(
        "reverted",
        "A remaining-funds broadcast or announcement failed on every send; its batch requires attention",
      )
    await this.assertNoNewFunds()
  }

  /**
   * Bring every sent batch up to date from chain evidence. It never signs and never sends. The
   * rail's claim of a batch's amount is its receipt and proves its refund. A spent refund
   * nullifier on L1 is the refund, whatever its carrier's receipt says.
   */
  private async reconcileBatches(): Promise<void> {
    const o = this.o
    for (const { id, batch } of await this.remaining()) {
      if (!batch.broadcastTx || batch.received) continue
      if (await this.settled(batch)) {
        await o.batches.set(id, { ...batch, refunded: true, received: true })
      } else if (!batch.refunded && (await o.runtime.refunded(batch.sourceSelection!))) {
        await o.batches.set(id, { ...batch, refunded: true })
      }
    }
  }

  /** Funds that reach the source once every batch settled wait for the user's approval. */
  private async assertNoNewFunds(): Promise<void> {
    if ((await this.allSettled()) && (await this.movable(true)))
      throw new ApprovalNeededError("More funds reached the old version; approve moving them")
  }

  /** Whether every planned batch has been sent. */
  async remainingSent(): Promise<boolean> {
    return (await this.remaining()).every(({ batch }) => !!batch.broadcastTx)
  }

  /**
   * Complete once every planned batch settled, its announcement is on L1, and a fresh scan finds
   * no batch to move.
   */
  async remainingComplete(): Promise<boolean> {
    if (!(await this.allSettled()) || !(await this.allAnnounced())) return false
    return !(await this.movable(true))
  }

  /** Follow durable refund selections to their destination, independent of the plan and its binding. */
  observeSubmitted(sendStarted: boolean): Promise<SubmittedFundsState> {
    return this.submittedBatches(sendStarted)
  }

  /** Repair only an exact saved operation or its missing announcement, on the same route. */
  async repairSubmitted(signal?: AbortSignal, gate?: MigrationSendGate): Promise<void> {
    await this.submittedBatches(true, { signal, gate })
  }

  private async submittedBatches(
    sendStarted: boolean,
    repair?: { signal?: AbortSignal; gate?: MigrationSendGate },
  ): Promise<SubmittedFundsState> {
    const states = new Set<SubmittedFundsState>()
    const sent: { id: string; batch: MigrationFundingBatch }[] = []
    for (let index = 0; ; index++) {
      const id = `remaining-${index}`
      const batch = await this.o.batches.get(id)
      if (!batch) break
      if (batch.abandoned) continue
      if (!batch.broadcastTx) {
        states.add(sendStarted && !batch.hashBeforeSend ? "unknown" : "replan")
      } else {
        const entry = { id, batch: { ...batch } }
        states.add(await this.observeBatch(entry.id, entry.batch))
        sent.push(entry)
      }
    }
    if ((!states.size && sendStarted) || states.has("unknown")) return "unknown"
    if (states.has("repair")) {
      if (repair) await this.resendDueBatches(repair.signal, false, repair.gate, sent)
      return "repair"
    }
    if (states.has("waiting")) return "waiting"
    return states.has("replan") || (await this.movable(true)) ? "replan" : "complete"
  }

  private async observeBatch(
    id: string,
    batch: MigrationFundingBatch,
  ): Promise<SubmittedFundsState> {
    if (
      !batch.direct ||
      !batch.sourceSelection?.length ||
      !sameAddress(batch.recipient, batch.direct.recipientCommitment) ||
      BigInt(batch.amount) <= 0n ||
      !(await this.ownsDeposit(batch))
    )
      return "unknown"
    const received = await this.settled(batch)
    const refunded =
      received || !!batch.refunded || (await this.o.runtime.refunded(batch.sourceSelection))
    const carrier = await this.receipt(batch.broadcastTx!)
    const announcement =
      !batch.announced && batch.announcementTx
        ? await this.receipt(batch.announcementTx)
        : undefined
    const announced = !!batch.announced || onL1(carrier) || (!!announcement && onL1(announcement))
    if (
      received !== !!batch.received ||
      refunded !== !!batch.refunded ||
      announced !== !!batch.announced
    ) {
      Object.assign(batch, { received, refunded, announced })
      await this.o.batches.set(id, batch)
    }
    if (received && announced) return "complete"
    if (
      carrierState(carrier) === "pending" ||
      (announcement && carrierState(announcement) === "pending")
    )
      return "waiting"
    const failed = carrierState(carrier) === "failed"
    if (refunded) {
      if (announced || !failed || (announcement && carrierState(announcement) === "included"))
        return "waiting"
      return this.onRoute(batch) && (batch.announcements ?? 0) < MAX_MIGRATION_ANNOUNCEMENTS
        ? "repair"
        : "unknown"
    }
    if (this.resendDue(batch, failed)) return batch.operation ? "repair" : "unknown"
    const sentAt = batch.resentAt ?? batch.sentAt
    return failed || (sentAt !== undefined && Date.now() - sentAt >= MIGRATION_RESEND_AFTER_MS)
      ? "unknown"
      : "waiting"
  }
}
