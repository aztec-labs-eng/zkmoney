import type { FunctionCall } from "@aztec-labs/stdlib/abi"
import { TxHash, TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"
import type { L1Call } from "@obsidion/l1-contracts/l1_call.js"
import { RELAY_GAS_LIMITS } from "@obsidion/l1-contracts/relay_gas_limits.js"
import type {
  FrozenMigrationFundingBatch,
  FrozenRefundKind,
  MigrationFundingBatch,
  OxideEnvTuple,
} from "@obsidion/core/types"
import { isSponsorshipRefusal, WalletError } from "@obsidion/core/errors"
import { keccak256, parseAbi, toHex, type Address, type Hex } from "viem"
import { sameAddress } from "../../oxide/address.js"
import { relayEnded } from "../../relay/relayExpiry.js"
import type { RequestedRelay } from "../../relay/sponsoredRelays.js"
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
import {
  ApprovalNeededError,
  ApprovalSavedError,
  MigrationHaltedError,
  StalePlanError,
} from "./metadataMigration.js"
import { trackedRelay, UpgradeRail, type UpgradeBatch } from "./migrationRail.js"
import {
  migrationDirectAnnouncementCalls,
  migrationDirectCommitment,
  migrationSipaCoordinates,
  type MigrationDestinationContext,
} from "./migrationDeposit.js"

/** What a migration source reads and pays on the destination, and where it keeps its batches. */
export interface MetadataMigrationSourceOptions
  extends Omit<MigrationDestinationContext, "recipient" | "recoveryAccount"> {
  wallet: MetadataMigrationServiceOptions["wallet"]
  claimBaseFee: MetadataMigrationServiceOptions["claimBaseFee"]
  account: ObsidionAccount
  /** The registered OxideAccount; it recovers every migration SIPA. */
  owner: Address
  source: { tuple: OxideEnvTuple; tokenService: TokenService }
  /** The destination token, which the source route must deliver to. */
  tokenService: TokenService
  /** The migration rail, which pays every refund's batch, and the witness that opens it. */
  migration: MetadataMigrationServiceOptions["migration"]
  migrationGate: MetadataMigrationServiceOptions["migrationGate"]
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
 * A relayer calls the old portal's refund itself, with a relayer tip of 0.
 */
export interface MigrationExecutorRoute {
  executor: Address
  /** The old portal, which the refund call targets. */
  sourcePortal: Address
  /** The new portal the executor deposits into. */
  destinationPortal: Address
}

/** The most notes a measured refund holds. */
const MEASURED_NOTES = 10n

/** What each note past the measured ones adds: the measured slope, rounded up to 5,000. */
const GAS_PER_NOTE =
  (((RELAY_GAS_LIMITS.MIGRATION_FROZEN_NOTES_TEN_NOTES -
    RELAY_GAS_LIMITS.MIGRATION_FROZEN_NOTES_ONE_NOTE) /
    (MEASURED_NOTES - 1n) +
    4_999n) /
    5_000n) *
  5_000n

/**
 * The gas limit of the old portal's refund of `count` selections of `kind`, measured with the
 * migration executor's deposit. A refund paid to an L1 address runs less L1 work, so it fits.
 */
export function migrationRefundGasLimit(kind: FrozenRefundKind, count: number): bigint {
  if (kind === "frozen-deposit") return RELAY_GAS_LIMITS.MIGRATION_FROZEN_DEPOSIT
  if (kind === "unprocessed-deposit") return RELAY_GAS_LIMITS.MIGRATION_UNPROCESSED_DEPOSIT
  if (count <= 1) return RELAY_GAS_LIMITS.MIGRATION_FROZEN_NOTES_ONE_NOTE
  const past = BigInt(count) - MEASURED_NOTES
  if (past <= 0n) return RELAY_GAS_LIMITS.MIGRATION_FROZEN_NOTES_TEN_NOTES
  return RELAY_GAS_LIMITS.MIGRATION_FROZEN_NOTES_TEN_NOTES + past * GAS_PER_NOTE
}

/**
 * Where a refund pays. A commitment: the destination's migration executor deposits it, which is how
 * a migration moves frozen funds. An address: the source's own withdrawal executor pays it on L1,
 * as a self-refund to the user's own address does.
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
   * Prove this exact selection, and return the old portal's refund call, which pays no relayer
   * tip. The runtime validates the recipient and source spentness. A commitment refunds through the
   * migration route; an address through the source's own withdrawal executor.
   */
  build(
    selection: FrozenRefundSelection,
    recipient: FrozenRefundRecipient,
  ): Promise<{ amount: bigint; call: L1Call }>
  /** Positive on-chain refund evidence for every selected identifier. */
  refunded(ids: string[]): Promise<boolean>
}

/**
 * The least a relayed refund moves, in the base units of an 18-decimal token: 0.001 DAI or sUSDS.
 * Less is not worth its relay, so it stays on the source.
 */
export const MINIMUM_RELAYED_REFUND = 10n ** 15n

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
  | "claimBaseFee"
  | "wallet"
  | "destination"
  | "selfResolver"
  | "token"
  | "migration"
  | "migrationGate"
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
 * How long a refund that an older build broadcast may wait with its nullifier unspent before the
 * wallet asks for it through the relay: the relayer that read those broadcasts had that long.
 */
export const MIGRATION_RESEND_AFTER_MS = 2 * 60 * 60 * 1000

/** The most times a refund, or an account update, is asked again. */
export const MAX_MIGRATION_RESENDS = 3

/** The most times a batch's announcement is sent alone. */
export const MAX_MIGRATION_ANNOUNCEMENTS = 5

type CarrierState = "pending" | "failed" | "included"
type SponsorGate = (
  step: (operationId?: string, sent?: (txHash: string) => Promise<void>) => Promise<void>,
) => Promise<void>

type Receipt = { status?: TxStatus; executionResult?: TxExecutionResult }

/**
 * A carrier's state from its receipt. A dropped carrier never landed; a reverted one asked for
 * nothing.
 */
function carrierState(receipt: Receipt): CarrierState {
  if (receipt.status === TxStatus.DROPPED || receipt.executionResult === TxExecutionResult.REVERTED)
    return "failed"
  return receipt.executionResult === undefined ? "pending" : "included"
}

function needsAnnouncement(
  batch: MigrationFundingBatch,
  carrier: CarrierState,
  announcement?: CarrierState,
) {
  return (
    !batch.announced &&
    carrier === "failed" &&
    (batch.refunded || batch.received) &&
    announcement !== "included"
  )
}

/** Whether the rail refused a batch for a reason that passes: fees, its balance or an allowance. */
function railRefusesForNow(error: unknown): boolean {
  return error instanceof WalletError && isSponsorshipRefusal(error.code)
}

function late(batch: MigrationFundingBatch) {
  const last = batch.resentAt ?? batch.sentAt
  return last !== undefined && Date.now() - last >= MIGRATION_RESEND_AFTER_MS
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

/**
 * A frozen source's funds, moved only through the destination's migration executor. Each batch is a
 * direct deposit into the destination portal under a recipient commitment, with no SIPA and no
 * relayer tip: the migration rail pays a relayer to call the old portal's refund. Each refund is
 * asked in its own transaction on the destination, which names no account; no old-L2 transaction.
 * The source moves only funds and never carries an account update.
 */
export class FrozenMetadataMigrationSource implements MetadataMigrationSource {
  readonly identity: string
  /** A frozen source moves only funds. */
  readonly fundsOnly = true
  private readonly route: MigrationExecutorRoute
  private readonly rail: UpgradeRail
  private prepared = new Map<string, Awaited<ReturnType<FrozenMigrationRuntime["build"]>>>()

  constructor(private readonly o: Options) {
    if (!o.runtime.migration)
      throw new Error(
        "A frozen source moves funds only through the destination's migration executor, and the destination publishes no migration feature for it",
      )
    this.route = o.runtime.migration
    this.rail = new UpgradeRail({
      wallet: o.wallet,
      client: o.client,
      claimBaseFee: o.claimBaseFee,
      rail: o.migration,
      gate: o.migrationGate,
    })
    this.identity = keccak256(
      toHex(
        JSON.stringify({
          source: o.runtime.identity,
          destination: [
            o.destination.portal,
            sipaFactoryOf(o.destination.generation, OxideSipaIntent.Deposit),
            String(o.destination.rollupVersion),
            o.destinationAsset,
            o.migration.user.toString(),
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
      recipient: o.migration.user,
      recoveryAccount: o.owner,
    }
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
   * Frozen while it holds any funds, even too little for a batch, or while the run has a sent batch:
   * a run prepared again after it sent every batch still follows them to the end.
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

  /** Whether one batch moves anything. */
  async movable(fresh = false): Promise<boolean> {
    const candidates = await this.inventory(fresh)
    return !!selectFrozenBatch({ ...candidates, minimumAmount: MINIMUM_RELAYED_REFUND })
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
    if (
      (!batch.broadcastTx && !batch.announcementTx && !batch.announced) ||
      !batch.direct ||
      !this.o.directDepositClaimed
    )
      return false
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
      if (batch.announced) continue
      if (!(await this.sentStates(batch)).announced) return false
      await this.o.batches.set(id, { ...batch, announced: true })
    }
    return true
  }

  /** Every batch a run takes, chosen as recovery chooses them. */
  async quote(): Promise<MigrationSourceQuote> {
    const { candidates, waiting = 0n, ...limits } = await this.inventory()
    const minimumAmount = MINIMUM_RELAYED_REFUND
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

  /** Whether a batch names the current route's executor. */
  private onRoute(batch: MigrationFundingBatch): boolean {
    return !!batch.direct && sameAddress(batch.direct.executor ?? "", this.route.executor)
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
    const built = this.prepared.get(key) ?? (await this.o.runtime.build({ kind, ids }, target))
    if (built.amount !== BigInt(batch.amount))
      throw new Error("Restored source proof amount changed")
    await this.validateCall(built.call)
    this.prepared.set(key, built)
    return {
      netAmount: built.amount,
      call: built.call,
      asksApproval: asksApproval(kind),
    }
  }

  /**
   * Verify the refund against the deployed source portal and verifier before spending the rail's
   * allowance on it. The call must target the route's old portal. eth_call discards all effects.
   */
  private async validateCall(call: L1Call) {
    if (!sameAddress(call.to, this.route.sourcePortal))
      throw new Error("The refund does not call the route's source portal")
    await this.o.client.call({ account: this.o.owner, to: call.to, data: call.data })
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
   * funds no saved batch covers are planned anew. New coordinates avoid every saved batch of this
   * run and the coordinates that the account's other runs saved (the `reservedCoordinates` option).
   */
  async prepareRemaining(
    opts: {
      signal?: AbortSignal
      onApproval?: (approved: number, total: number) => Promise<void>
    } = {},
  ): Promise<void> {
    const o = this.o
    const route = this.route
    await o.runtime.validate(o.destinationAsset)
    const { candidates, waiting: _, ...limits } = await this.candidates()
    const available = new Map(candidates.map((c) => [c.id, BigInt(c.amount)]))
    const minimumAmount = MINIMUM_RELAYED_REFUND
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
    // An unsent batch whose selection lost an id, or that is not on the current route, is planned
    // again. A sent batch stays: its refund is valid on chain. A sent batch whose feature the
    // manifest has since replaced keeps its ids covered here, and is never asked again (see
    // `resendDue`).
    const saved: { id: string; batch: FrozenMigrationFundingBatch }[] = []
    for (const entry of await this.remaining()) {
      const ids = entry.batch.sourceSelection!
      const holds =
        ids.every((id) => available.has(id)) &&
        ids.reduce((sum, id) => sum + available.get(id)!, 0n) === BigInt(entry.batch.amount) &&
        this.onRoute(entry.batch)
      if (entry.batch.broadcastTx || holds) saved.push(entry)
      else await o.batches.set(entry.id, { ...entry.batch, abandoned: true })
    }
    const covered = new Set(saved.flatMap(({ batch }) => batch.sourceSelection!))
    let left = candidates.filter((c) => !covered.has(c.id))
    const taken: { day: number; nonce: number }[] = [
      ...saved.map(({ batch }) => batch.direct),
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
        recipient: recipientCommitment,
        amount: String(selected.amount),
        exitFee: "0",
        depositFee: "0",
        sourceSelection: selected.ids,
        sourceKind: selected.kind,
        fromBlock: String(await o.client.getBlockNumber()),
        createdAt: Date.now(),
        direct: { executor: route.executor, ...coordinates, recipientCommitment },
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
   * since the next spends the allowance note it leaves. A send never waits for a refund on L1, nor
   * for the account update. Proofs come from memory or a rebuild from saved approvals; this never
   * plans a batch. A sent batch whose carrier failed, or whose refund no relayer ran in time, is
   * asked again; see {@link resendDue}. A failed carrier never holds up the batches after it. Each
   * send runs inside `gate`.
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
      const { state } = await this.send(id, batch, carrier, 0, signal, { sentAt: Date.now() }, gate)
      if (state === "pending") return
    }
    await this.reconcileRemaining(signal, gate)
  }

  /**
   * Whether a sent batch's refund is asked again: its carrier `failed`, or its relay request
   * expired unrun. It is asked again fewer than {@link MAX_MIGRATION_RESENDS} times, and never
   * while a request is live. A refund that an older build broadcast has no request: it is asked
   * {@link MIGRATION_RESEND_AFTER_MS} after its last send, however often that build sent it, since
   * no relayer reads those broadcasts. A batch whose route changed is never asked again here, and
   * `prepareRemaining` never plans its funds again.
   */
  private async resendDue(batch: MigrationFundingBatch, failed: boolean): Promise<boolean> {
    if (batch.refunded || batch.received || !batch.broadcastTx || !batch.direct) return false
    if (!this.onRoute(batch)) return false
    if (!batch.relay) return failed || late(batch)
    if ((batch.resends ?? 0) >= MAX_MIGRATION_RESENDS) return false
    return failed || relayEnded(this.o.client, batch.relay, Date.now())
  }

  /** Whether no relayer can run a sent refund: its carrier failed or its request expired. */
  private async unrunnable(batch: MigrationFundingBatch, carrier: CarrierState) {
    return (
      carrier === "failed" || (!!batch.relay && relayEnded(this.o.client, batch.relay, Date.now()))
    )
  }

  /** The refund call a sent batch saved; an older build saved it in its Broadcaster operation. */
  private savedCall(batch: MigrationFundingBatch): L1Call | undefined {
    if (batch.call) return batch.call
    return batch.operation && { to: this.route.sourcePortal, data: batch.operation.calldata }
  }

  /** The states of a sent batch's carrier and, until it is announced, of its lone announcement. */
  private async sentStates(batch: MigrationFundingBatch) {
    const carrier = batch.broadcastTx ? await this.receipt(batch.broadcastTx) : undefined
    const announcement =
      batch.announcementTx && !batch.announced
        ? await this.receipt(batch.announcementTx)
        : undefined
    return {
      carrier: carrierState(carrier ?? {}),
      announcement: announcement && carrierState(announcement),
      announced:
        !!batch.announced || (!!carrier && onL1(carrier)) || (!!announcement && onL1(announcement)),
    }
  }

  /**
   * Ask again, in order, for each sent batch that {@link resendDue} selects, and for a failed one
   * again at once while it has asks left. Call it after the reconcile, which marks a batch whose
   * refund nullifier is spent. A request that follows an expired one carries the next attempt, so
   * more gas and tip; one that follows a failed carrier carries the same. A refunded batch whose
   * carrier failed gets its announcement alone, sent again while it fails, up to
   * {@link MAX_MIGRATION_ANNOUNCEMENTS} times: a relayer can run a refund from a block that is
   * dropped later, and the carrier is not sent again. It sends nothing while any of these
   * transactions is not yet included, a refunded batch's too, since a send now may spend the note
   * that one needs. `rebuild` lets a batch with no saved call prove its refund again; without it,
   * such a batch is not asked again. Without `rebuild`, or once a refund no relayer can run has
   * no ask left, a rail that refuses the request for now stops the pass with no error, and a later
   * pass tries again. Returns whether a refund no relayer can run, or a refunded batch's
   * announcement, is never asked again.
   */
  private async resendDueBatches(
    signal: AbortSignal | undefined,
    rebuild: boolean,
    gate: MigrationSendGate | undefined,
    observed?: { id: string; batch: MigrationFundingBatch }[],
  ): Promise<boolean> {
    const sent = observed ?? (await this.remaining()).filter(({ batch }) => batch.broadcastTx)
    const exhausted = async (batch: MigrationFundingBatch, state: CarrierState) =>
      !batch.refunded &&
      !batch.received &&
      (await this.unrunnable(batch, state)) &&
      !(await this.resendDue(batch, state === "failed"))
    const states: Awaited<ReturnType<FrozenMetadataMigrationSource["sentStates"]>>[] = []
    let stuck = false
    for (const { batch } of sent) {
      const read = await this.sentStates(batch)
      if (read.carrier === "pending" || read.announcement === "pending") return false
      states.push(read)
      stuck ||= await exhausted(batch, read.carrier)
    }
    for (const [i, { id, batch: first }] of sent.entries()) {
      if (observed && !this.onRoute(first)) continue
      let batch: MigrationFundingBatch = first
      let state = states[i]!.carrier
      const submit: SponsorGate | undefined = observed
        ? (step) =>
            (gate ?? ((run) => run()))(async (...args) => {
              if (await this.stillNeedsRepair(id, batch, state)) await step(...args)
            })
        : gate
      while (
        (rebuild || this.savedCall(batch)) &&
        (await this.resendDue(batch, state === "failed"))
      ) {
        signal?.throwIfAborted()
        const attempt = batch.relay ? batch.relay.attempt + (state === "failed" ? 0 : 1) : 0
        try {
          ;({ batch, state } = await this.send(
            id,
            batch,
            await this.carrier(id, batch),
            attempt,
            signal,
            // A batch's first request starts the count: an older build counted its own sends.
            { resends: batch.relay ? (batch.resends ?? 0) + 1 : 0, resentAt: Date.now() },
            submit,
          ))
        } catch (error) {
          // Refunded or no longer refundable since the reconcile: nothing to ask again.
          if (error instanceof StalePlanError) break
          if ((!rebuild || stuck) && railRefusesForNow(error)) return stuck
          throw error
        }
        if (state === "pending") return false
      }
      stuck ||= await exhausted(batch, state)
      if (!needsAnnouncement(batch, state, states[i]!.announcement)) continue
      if ((batch.announcements ?? 0) >= MAX_MIGRATION_ANNOUNCEMENTS) {
        stuck = true
        continue
      }
      signal?.throwIfAborted()
      if ((await this.announce(id, batch, signal, submit)) === "pending") return false
    }
    return stuck
  }

  private async stillNeedsRepair(id: string, batch: MigrationFundingBatch, carrier: CarrierState) {
    const live = await this.o.batches.get(id)
    if (
      !live ||
      live.abandoned ||
      !this.onRoute(live) ||
      live.broadcastTx !== batch.broadcastTx ||
      live.announcementTx !== batch.announcementTx
    )
      return false
    const latest = { ...live }
    return (
      (await this.observeBatch(id, latest)) === "repair" &&
      !!latest.refunded === !!batch.refunded &&
      carrierState(await this.receipt(live.broadcastTx!)) === carrier
    )
  }

  /**
   * Sends a batch's carrier, whose relay request is the one after `attempt` expired ones, and saves
   * its hash, its refund call and its request with `update`. Returns the saved batch and its
   * carrier's state.
   */
  private async send(
    id: string,
    batch: MigrationFundingBatch,
    carrier: { calls: FunctionCall[]; call: L1Call },
    attempt: number,
    signal: AbortSignal | undefined,
    update: Partial<MigrationFundingBatch>,
    gate?: SponsorGate,
  ): Promise<{ batch: MigrationFundingBatch; state: CarrierState }> {
    let saved = batch
    const relay = {
      call: carrier.call,
      gasLimit: migrationRefundGasLimit(batch.sourceKind ?? "note", batch.sourceSelection!.length),
      attempt,
    }
    const save = async (hash: string, requests: RequestedRelay[]) => {
      const next = {
        ...batch,
        ...update,
        broadcastTx: hash,
        call: carrier.call,
        relay: trackedRelay(requests[0]!, attempt),
      }
      await this.o.batches.set(id, next)
      saved = next
    }
    const state = await this.sponsored(
      { calls: carrier.calls, relays: [relay] },
      signal,
      save,
      gate,
    )
    return { state, batch: saved }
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
    const calls = await migrationDirectAnnouncementCalls(
      this.account,
      day,
      nonce,
      recipientCommitment,
    )
    return this.sponsored({ calls, relays: [] }, signal, save, gate)
  }

  /**
   * Sends `batch` on the migration rail. `save` persists the transaction's hash, and the requests
   * of its relays, before it is submitted. The send and the save run inside `gate`, as the
   * operation that `gate` names. Returns the transaction's state: a send that fails once its hash
   * is saved is read from its receipt, not thrown.
   */
  private async sponsored(
    batch: UpgradeBatch,
    signal: AbortSignal | undefined,
    save: (hash: string, requests: RequestedRelay[]) => Promise<void>,
    gate: SponsorGate = (step) => step(),
  ): Promise<CarrierState> {
    let sent = undefined as string | undefined
    try {
      await gate(async (operationId, opSent) => {
        // A send cancelled while it waited its turn never starts.
        signal?.throwIfAborted()
        await this.rail.send(batch, {
          operationId,
          onTxHash: async (hash, requests) => {
            signal?.throwIfAborted()
            await save(hash, requests)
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
   * A batch's carrier: the deposit's announcement to the account on L2, and the old portal's refund
   * call that the transaction asks a relayer to run. The transaction carries nothing else, so
   * nothing public in it names the account. No SIPA exists; the announcement lets any device of the
   * account find the deposit by its commitment and claim it. Asking again carries the same
   * announcement, with the same salt, and the refund call saved at the first ask byte for byte,
   * checked against the old portal again; a batch with no saved call is proven again.
   */
  private async carrier(
    id: string,
    batch: MigrationFundingBatch,
  ): Promise<{ calls: FunctionCall[]; call: L1Call }> {
    const saved = this.savedCall(batch)
    if (saved) {
      if (await this.o.runtime.refunded(batch.sourceSelection!))
        throw new StalePlanError("The selected frozen batch has already been refunded")
      await this.validateCall(saved)
    }
    const call = saved ?? (await this.restore(id, batch.recipient as Address)).call
    const { day, nonce, recipientCommitment } = batch.direct!
    return {
      calls: await migrationDirectAnnouncementCalls(this.account, day, nonce, recipientCommitment),
      call,
    }
  }

  /**
   * Bring every sent batch up to date from chain evidence, then ask again for each refund that is
   * due ({@link resendDue}), byte for byte as first asked, and send the announcement of each
   * refunded batch whose carrier failed. Asking again needs no approval: a batch with no saved call
   * is not asked again here. A refund no relayer can run, or an announcement, with no ask left
   * stops the run for the user. Funds that reach the source once every batch settled wait for the
   * user's approval. A cancelled `signal` stops it before a send records a new hash. Each send runs
   * inside `gate`.
   */
  async reconcileRemaining(signal?: AbortSignal, gate?: MigrationSendGate): Promise<void> {
    await this.reconcileBatches()
    if (await this.resendDueBatches(signal, false, gate))
      throw new MigrationHaltedError(
        "reverted",
        "A remaining-funds refund or announcement has no ask left; its batch requires attention",
      )
    await this.assertNoNewFunds()
  }

  /**
   * Bring every sent batch up to date from chain evidence. It never signs and never sends. The
   * rail's claim of a batch's amount is its receipt and proves its refund. A spent refund
   * nullifier on L1 is the refund, whatever its carrier's receipt says.
   */
  private async reconcileBatches(): Promise<void> {
    for (const { id, batch } of await this.remaining()) {
      if (!batch.broadcastTx || batch.received) continue
      await this.recordEvidence(id, batch)
    }
  }

  private async recordEvidence(
    id: string,
    batch: MigrationFundingBatch,
    announced = !!batch.announced,
  ) {
    const received = await this.settled(batch)
    const refunded =
      received || !!batch.refunded || (await this.o.runtime.refunded(batch.sourceSelection!))
    if (
      received !== !!batch.received ||
      refunded !== !!batch.refunded ||
      announced !== !!batch.announced
    ) {
      Object.assign(batch, { received, refunded, announced })
      await this.o.batches.set(id, batch)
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

  /** Ask again only for an exact saved refund call or its missing announcement, on the route. */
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
      if (!batch.broadcastTx && !batch.announcementTx && !batch.announced) {
        states.add(
          batch.sentAt !== undefined || batch.refunded || batch.received ? "unknown" : "replan",
        )
      } else {
        const entry = { id, batch: { ...batch } }
        states.add(await this.observeBatch(entry.id, entry.batch))
        if (batch.broadcastTx) sent.push(entry)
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
    if (batch.received && batch.announced) return "complete"
    const { carrier, announcement, announced } = await this.sentStates(batch)
    await this.recordEvidence(id, batch, announced)
    if (batch.received && batch.announced) return "complete"
    if (!batch.broadcastTx) return "unknown"
    if (carrier === "pending" || announcement === "pending") return "waiting"
    if (batch.refunded) {
      if (!needsAnnouncement(batch, carrier, announcement)) return "waiting"
      return this.onRoute(batch) && (batch.announcements ?? 0) < MAX_MIGRATION_ANNOUNCEMENTS
        ? "repair"
        : "unknown"
    }
    if (this.savedCall(batch) && (await this.resendDue(batch, carrier === "failed")))
      return "repair"
    // A live request can still run, as in a live run: only a refund that is not asked again stops.
    return (await this.unrunnable(batch, carrier)) ? "unknown" : "waiting"
  }
}
