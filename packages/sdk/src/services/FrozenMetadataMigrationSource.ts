import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { TxHash, TxExecutionResult } from "@aztec-labs/stdlib/tx"
import { broadcastL1Operation } from "@oxide/oxide-client/broadcaster_calls.js"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import {
  L1OperationCondition,
  type BroadcastL1Operation,
} from "@oxide/oxide-lib/l1_operation_calldata.js"
import type {
  FrozenRefundKind,
  MigrationFundingBatch,
  MigrationSavedOperation,
} from "@obsidion/core/types"
import { keccak256, parseAbi, toHex, type Address, type Hex } from "viem"
import type { MetadataMigrationSource, MigrationSourceQuote } from "./MetadataMigrationService.js"
import type { LiveMetadataMigrationSourceOptions } from "./LiveMetadataMigrationSource.js"
import { buildClaimSponsorPayload } from "../feePaymentMethod/claimSponsoredCall.js"
import { claimFpcSponsoredFee } from "../feePaymentMethod/claimFpcBatchGas.js"
import {
  ApprovalNeededError,
  MigrationHaltedError,
  readOrdinaryDepositFee,
  StalePlanError,
} from "./metadataMigration.js"
import { quoteFrozenRefundTip } from "../oxide/frozenRefundTip.js"
import {
  migrationDepositCalls,
  migrationDirectAnnouncementCalls,
  migrationDirectCommitment,
  migrationSipaCoordinates,
  resolveMigrationDeposit,
  type MigrationDestinationContext,
} from "./migrationDeposit.js"

export interface FrozenRefundCandidate {
  /** The portal refund nullifier. */
  id: string
  amount: string
  kind: FrozenRefundKind
  /** The escrow an `escrow-note` belongs to. */
  owner?: string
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

/** Where a refund pays: a deposit address, or, on a {@link MigrationExecutorRoute}, a deposit commitment. */
export type FrozenRefundRecipient = Address | { recipientCommitment: Hex }

/** A short user-facing message for one of oxide's `canMigrate` reasons. It names no amounts. */
export function migrationSubsidyMessage(reason: string): string {
  if (reason.includes("not frozen")) return "The old version is not closed yet."
  if (reason.includes("below the subsidy minimum")) return "This amount is too small to move."
  if (reason.includes("price feed")) return "Price data is out of date. Try again later."
  if (reason.includes("balance")) return "The fund that pays for moves is low. Try again later."
  if (reason.includes("pays nothing")) return "Moves are paused. Try again later."
  return "Moves are not available now. Try again later."
}

/**
 * The migration subsidy would not pay the relayer of this refund now, so no relayer is expected to
 * run it. `reasons` are oxide's raw `canMigrate` reasons; `messages` and the error message are
 * their short user-facing forms. It can clear by itself, for example when the price feed updates.
 */
export class MigrationSubsidyNotReadyError extends Error {
  readonly messages: string[]

  constructor(readonly reasons: string[]) {
    const messages = [...new Set(reasons.map(migrationSubsidyMessage))]
    super(messages.join(" "))
    this.messages = messages
    this.name = "MigrationSubsidyNotReadyError"
  }
}

/** Implemented inside the source generation. No source Aztec objects cross this boundary. */
export interface FrozenMigrationRuntime {
  /** Pins the source account, chain, portal, asset, executor and proof generation. */
  identity: string
  /** Present when the destination migrates this source through its migration executor. */
  readonly migration?: MigrationExecutorRoute
  /** Validate the source deployment, freeze state, and destination funding asset on chain. */
  validate(destinationAsset: Address): Promise<void>
  /**
   * Fresh source data of the kinds this runtime refunds, excluding nullifiers already refunded on
   * L1. Errors must propagate. `fresh` re-reads what the runtime may memoize between calls.
   */
  candidates(opts?: { fresh?: boolean }): Promise<FrozenRefundCandidates>
  /**
   * Prove this exact selection. The runtime validates recipient, tip, and source spentness. On the migration route
   * the recipient is a commitment and the tip is 0.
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
   * Migration route only: throws {@link MigrationSubsidyNotReadyError} unless a fresh read shows that the subsidy pays
   * the relayer of this refund. Called right before the refund is broadcast.
   */
  assertMigrationReady?(selection: FrozenRefundSelection, amount: bigint): Promise<void>
  /** Migration route only: the least one refund must move for the subsidy to pay. */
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
 * The next refund batch that nets more than `minimumNetAmount` after the relayer tip, or none.
 *
 * A deposit is refunded alone, and a payment link's escrow on its own once no deposit clears the
 * minimum: a link's refund asks no approval, so it never holds back one. The account's notes take the
 * covering subset with the smallest total, so later batches stay affordable, then the smallest
 * remaining notes ride along up to the caps. This is a heuristic, not an optimal partition: whatever
 * no affordable batch can take is a stranded residual.
 */
export function selectFrozenBatch(o: {
  candidates: FrozenRefundCandidate[]
  maxNotesPerBatch: number
  maxBatchAmount: bigint
  minimumNetAmount: bigint
  tip: bigint
}): { kind: FrozenRefundKind; ids: string[]; amount: bigint } | undefined {
  if (
    !Number.isSafeInteger(o.maxNotesPerBatch) ||
    o.maxNotesPerBatch < 1 ||
    o.maxBatchAmount <= 0n ||
    o.minimumNetAmount <= 0n
  ) {
    throw new Error("Invalid frozen-source batch limit or funding quote")
  }
  const ids = new Set<string>()
  for (const c of o.candidates) {
    if (BigInt(c.amount) <= 0n || ids.has(c.id) || (c.kind === "escrow-note" && !c.owner))
      throw new Error("Invalid frozen-source candidate")
    ids.add(c.id)
  }
  const need = o.minimumNetAmount + o.tip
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

/** Re-planning asks for every approval and proof again, so a shorter gas spike is waited out. */
export const TIP_SHORTFALL_WAIT_MS = 60 * 60 * 1000

const outwaited = (batch: MigrationFundingBatch) =>
  Date.now() - (batch.createdAt ?? 0) > TIP_SHORTFALL_WAIT_MS

type Options = Pick<
  LiveMetadataMigrationSourceOptions,
  | "client"
  | "wallet"
  | "destination"
  | "selfResolver"
  | "token"
  | "broadcaster"
  | "registered"
  | "owner"
  | "batches"
  | "received"
  | "swept"
> & {
  runtime: FrozenMigrationRuntime
  destinationAsset: Address
  /** Nothing more arrives at deposit address `recipient`: its deposit settled, credited or not. */
  depositSettled?(recipient: Address): Promise<boolean>
  /**
   * Whether the deposit rail has claimed the direct deposit under `recipientCommitment` on the
   * destination. The rail finds and records that deposit itself, so a true answer settles the
   * batch. Without it, a direct batch never settles.
   */
  directDepositClaimed?(recipientCommitment: Hex): Promise<boolean>
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

const TX_AMOUNT_CAP_ABI = parseAbi(["function TX_AMOUNT_CAP() view returns (uint256)"])

/**
 * How long a sent direct batch may wait with its refund nullifier unspent before the wallet sends
 * its broadcast again. A direct batch pays the relayer only through the migration subsidy, and the
 * relayer drops an operation that it cannot run at a profit once the operation is older than its
 * pending age, for example while the subsidy pot is empty or its price feed is stale. A new send
 * of the same broadcast gives the relayer the operation again.
 */
export const MIGRATION_RESEND_AFTER_MS = 2 * 60 * 60 * 1000

/** The most times a direct batch's broadcast is sent again. */
export const MAX_MIGRATION_RESENDS = 3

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
 * Frozen funds are released only by broadcasts on the destination; no old-L2 transaction.
 *
 * On a {@link MigrationExecutorRoute} the source moves only funds: each batch is a direct deposit under a recipient
 * commitment, with no SIPA and no relayer tip, and no batch funds a metadata update.
 */
export class FrozenMetadataMigrationSource implements MetadataMigrationSource {
  readonly identity: string
  private prepared = new Map<string, Awaited<ReturnType<FrozenMigrationRuntime["build"]>>>()

  constructor(private readonly o: Options) {
    this.identity = keccak256(
      toHex(
        JSON.stringify({
          source: o.runtime.identity,
          destination: [
            o.destination.portal,
            o.destination.factory,
            String(o.destination.rollupVersion),
            o.destinationAsset,
            o.registered.user.toString(),
          ],
        }),
      ),
    )
  }

  private get deposits(): MigrationDestinationContext {
    const o = this.o
    return { ...o, node: o.wallet.node, recipient: o.registered.user, recoveryAccount: o.owner }
  }

  private get route(): MigrationExecutorRoute | undefined {
    return this.o.runtime.migration
  }

  /** A source on the migration executor route moves only funds; another source funds the metadata update. */
  get fundsOnly(): boolean {
    return !!this.route
  }

  /**
   * The least a batch nets. On the migration route no SIPA charges a fee, so it is the subsidy's
   * minimum migrated amount (at least 1) whatever the caller asks; otherwise the caller's minimum.
   */
  private async batchMinimum(minimumNetAmount: bigint): Promise<bigint> {
    if (!this.route) return minimumNetAmount
    const least = (await this.o.runtime.minimumMigratedAmount?.()) ?? 0n
    return least > 0n ? least : 1n
  }

  /** On the migration route: a batch pays no deposit fee, and moves at least the subsidy's minimum. */
  async depositTerms(): Promise<{ fee: bigint; minimum: bigint } | undefined> {
    return this.route ? { fee: 0n, minimum: await this.batchMinimum(0n) } : undefined
  }

  private destinationCap?: Promise<bigint>

  /**
   * The runtime's candidates and limits. On the migration route the refund deposits into the
   * destination portal in the same call, so a batch also stays within that portal's per-transaction
   * cap, read once. Its rate limit changes over time and stays a retry.
   */
  private async candidates(opts?: { fresh?: boolean }): Promise<FrozenRefundCandidates> {
    const read = await this.o.runtime.candidates(opts)
    const route = this.route
    if (!route) return read
    if (!this.destinationCap) {
      const pending = this.o.client.readContract({
        address: route.destinationPortal,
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

  async state(): Promise<"frozen" | "empty"> {
    return (await this.inventory()).candidates.length ? "frozen" : "empty"
  }

  /** The relayer tip of a refund. The migration route pays no tip: the subsidy pays the relayer. */
  private async quoteTip(): Promise<{ relayerTip: bigint; minPayout: bigint }> {
    if (this.route) return { relayerTip: 0n, minPayout: 0n }
    return quoteFrozenRefundTip(this.o.client, this.o.destination.chainId)
  }

  /** Whether one batch nets more than `minimumNetAmount` after the relayer tip. */
  async movable(minimumNetAmount: bigint, fresh = false): Promise<boolean> {
    const candidates = await this.inventory(fresh)
    const { relayerTip: tip } = await this.quoteTip()
    return !!selectFrozenBatch({
      ...candidates,
      minimumNetAmount: await this.batchMinimum(minimumNetAmount),
      tip,
    })
  }

  /** Everything the source holds for the account, dust and waiting deposits included. */
  async holdings(): Promise<bigint> {
    const { candidates, waiting = 0n } = await this.inventory(true)
    return candidates.reduce((sum, c) => sum + BigInt(c.amount), waiting)
  }

  /**
   * Nothing more arrives for a batch: it is received, or its refund's deposit settled. A direct batch
   * settles once it is sent and the rail has claimed its deposit: the rail records the executor's
   * portal deposit itself, so the claim is the only signal and no L1 read is made here.
   */
  private async settled(batch: MigrationFundingBatch): Promise<boolean> {
    if (batch.received) return true
    // An unsent direct batch has no deposit to claim yet.
    if (batch.direct)
      return (
        !!batch.broadcastTx &&
        !!(await this.o.directDepositClaimed?.(batch.direct.recipientCommitment))
      )
    if (!batch.refunded) return false
    return !!(await this.o.depositSettled?.(batch.recipient as Address))
  }

  private async allSettled(): Promise<boolean> {
    for (const { batch } of await this.remaining()) if (!(await this.settled(batch))) return false
    return true
  }

  /** Every batch a run takes, chosen as `prepare` and recovery choose them. */
  async quote(minimums: { first: bigint; later: bigint }): Promise<MigrationSourceQuote> {
    const { candidates, waiting = 0n, ...limits } = await this.inventory()
    const { relayerTip: tip } = await this.quoteTip()
    const [first, later] = [
      await this.batchMinimum(minimums.first),
      await this.batchMinimum(minimums.later),
    ]
    let left = candidates
    let movable = 0n
    let batches = 0
    let approvals = 0
    for (let minimumNetAmount = first; ; minimumNetAmount = later) {
      const batch = selectFrozenBatch({
        ...limits,
        candidates: left,
        minimumNetAmount,
        tip,
      })
      if (!batch) break
      movable += batch.amount
      batches++
      if (asksApproval(batch.kind)) approvals++
      left = left.filter((c) => !batch.ids.includes(c.id))
    }
    const stranded = left.reduce((sum, c) => sum + BigInt(c.amount), 0n)
    return { movable, stranded, waiting, batches, approvals, tip }
  }

  /** Keys a proof by what it commits to, so a batch stored under another id reuses it. */
  private proofKey(recipient: Address, kind: FrozenRefundKind, selection: string[], tip: string) {
    return keccak256(
      toHex(JSON.stringify([this.identity, recipient.toLowerCase(), kind, selection, tip])),
    )
  }

  private async read(id: string, recipient?: Address) {
    const batch = await this.o.batches.get(id)
    if (
      !batch ||
      batch.binding !== this.identity ||
      !batch.sourceSelection?.length ||
      (recipient && batch.recipient.toLowerCase() !== recipient.toLowerCase()) ||
      BigInt(batch.exitFee) < 0n ||
      BigInt(batch.amount) <= BigInt(batch.exitFee)
    ) {
      throw new StalePlanError("Stored frozen batch does not match this migration")
    }
    return batch
  }

  async prepare(
    recipient: Address,
    minimumNetAmount: bigint,
    onSelected?: (id: string) => Promise<void>,
    depositFee?: bigint,
  ) {
    const o = this.o
    if (this.route)
      throw new Error(
        "A source on the migration executor route moves only funds; its batches cannot fund a SIPA",
      )
    await o.runtime.validate(o.destinationAsset)
    // A frozen portal takes no funding cut; the refund pays only the relayer tip.
    const { relayerTip: tip } = await this.quoteTip()
    const selected = selectFrozenBatch({
      ...(await this.candidates()),
      minimumNetAmount,
      tip,
    })
    if (!selected)
      throw new Error(
        "No single frozen batch covers source execution and a positive destination deposit",
      )
    const { kind, ids, amount } = selected
    const id = this.proofKey(recipient, kind, ids, String(tip))
    // Saved before its approval, so a resumed preparation rebuilds this exact challenge.
    if (!(await o.batches.get(id)))
      await o.batches.set(id, {
        binding: this.identity,
        recipient,
        amount: String(amount),
        exitFee: String(tip),
        ...(depositFee === undefined ? {} : { depositFee: String(depositFee) }),
        sourceSelection: ids,
        sourceKind: kind,
        fromBlock: String(await o.client.getBlockNumber()),
        createdAt: Date.now(),
      })
    await onSelected?.(id)
    const built = await o.runtime.build({ kind, ids }, recipient, tip)
    if (built.amount !== amount) throw new Error("Source proof amount differs from the selection")
    await this.validateOperation(built.operation, recipient)
    this.prepared.set(id, built)
    return {
      id,
      netAmount: amount - tip,
      operation: built.operation,
      asksApproval: asksApproval(kind),
    }
  }

  /**
   * The commitment a direct batch deposits under, re-derived from its coordinates. Throws `StalePlanError` when the
   * batch is not on the current route or does not match its coordinates.
   */
  private async directRecipient(
    batch: MigrationFundingBatch,
  ): Promise<{ recipientCommitment: Hex }> {
    const route = this.route
    const direct = batch.direct
    if (
      !route ||
      !direct ||
      !sameAddress(direct.executor ?? "", route.executor) ||
      !sameAddress(direct.subsidy, route.subsidy) ||
      !sameAddress(batch.recipient, direct.recipientCommitment)
    )
      throw new StalePlanError("Stored frozen batch does not match the migration route")
    const { recipientCommitment } = await migrationDirectCommitment(
      this.deposits,
      direct.day,
      direct.nonce,
    )
    if (!sameAddress(recipientCommitment, direct.recipientCommitment))
      throw new MigrationHaltedError("recipient", "Direct deposit commitment changed")
    return { recipientCommitment }
  }

  /** `recipient` is the batch's deposit address, or on a direct batch its commitment. */
  async restore(id: string, recipient: Address) {
    const batch = await this.read(id, recipient)
    const kind = batch.sourceKind ?? "note"
    const ids = batch.sourceSelection!
    if (!!batch.direct !== !!this.route)
      throw new StalePlanError("Stored frozen batch does not match the migration route")
    const target: FrozenRefundRecipient = batch.direct
      ? await this.directRecipient(batch)
      : recipient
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
    if ((await this.quoteTip()).minPayout > BigInt(batch.exitFee)) {
      if (outwaited(batch))
        throw new StalePlanError("The frozen refund relayer tip no longer covers L1 gas")
      // Not stale: the run keeps the plan and retries.
      throw new Error("L1 gas is above the frozen refund relayer tip; waiting for it to fall")
    }
    const key = this.proofKey(recipient, kind, ids, batch.exitFee)
    const built =
      this.prepared.get(key) ??
      (await this.o.runtime.build({ kind, ids }, target, BigInt(batch.exitFee)))
    if (built.amount !== BigInt(batch.amount))
      throw new Error("Restored source proof amount changed")
    await this.validateOperation(built.operation, recipient)
    this.prepared.set(key, built)
    return {
      netAmount: built.amount - BigInt(batch.exitFee),
      operation: built.operation,
      asksApproval: asksApproval(kind),
    }
  }

  private async validateOperation(
    operation: Awaited<ReturnType<FrozenMigrationRuntime["build"]>>["operation"],
    recipient: Address,
  ) {
    // Verify against the deployed source portal and verifier before consuming destination
    // sponsorship. eth_call discards all effects. The migration subsidy accepts only the
    // operation executor as caller, so a migration refund is checked against the old portal it
    // forwards to unchanged.
    const route = this.route
    await this.o.client.call({
      account: route ? this.o.owner : recipient,
      to: route ? route.sourcePortal : (operation.target.toString() as Address),
      data: `0x${operation.calldata.toString("hex")}`,
    })
  }

  async fund(): Promise<void> {
    /* The destination broadcast carries the signed refund. */
  }

  /** Every saved `remaining-N` still in play, in order; an abandoned one is skipped. */
  private async remaining(): Promise<{ id: string; batch: MigrationFundingBatch }[]> {
    const out: { id: string; batch: MigrationFundingBatch }[] = []
    for (let index = 0; ; index++) {
      const id = `remaining-${index}`
      const batch = await this.o.batches.get(id)
      if (!batch) return out
      if (!batch.abandoned) out.push({ id, batch: await this.read(id) })
    }
  }

  private async nextIndex() {
    for (let index = 0; ; index++)
      if (!(await this.o.batches.get(`remaining-${index}`))) return index
  }

  /** The least a later batch nets: the route's floor, or one more than the ordinary deposit fee. */
  private async laterMinimum() {
    if (this.route) return this.batchMinimum(0n)
    return (await readOrdinaryDepositFee(this.o.client, this.o.destination)) + 1n
  }

  /**
   * Plan every later batch and prove it. Each batch's selection, coordinates and recipient are saved
   * before its approval; the batches still to approve go first, so a refused prompt never waits
   * behind proofs that ask nothing. Re-running it resumes: saved batches keep their ids, coordinates
   * and recipients, and only funds no saved batch covers are planned anew.
   */
  async prepareRemaining(
    minimumNetAmount: bigint,
    opts: {
      depositFee?: bigint
      /** The first batch's id: its selection is not a later batch's. */
      exclude?: string
      /** Coordinates another SIPA of this migration already uses. */
      reserved?: { day: number; nonce: number }[]
      signal?: AbortSignal
      onApproval?: (approved: number, total: number) => Promise<void>
    } = {},
  ): Promise<void> {
    const o = this.o
    await o.runtime.validate(o.destinationAsset)
    const first = new Set(opts.exclude ? (await this.read(opts.exclude)).sourceSelection! : [])
    const { candidates, waiting: _, ...limits } = await this.candidates()
    const available = new Map(candidates.map((c) => [c.id, BigInt(c.amount)]))
    const { relayerTip: tip, minPayout } = await this.quoteTip()
    const route = this.route
    // The subsidy's floor read now: its owner can raise it.
    if (route) await o.runtime.minimumMigratedAmount?.({ fresh: true })
    minimumNetAmount = await this.batchMinimum(minimumNetAmount)
    // An unsent batch whose selection lost an id, or overlaps the first batch, or whose tip L1 gas
    // outgrew past the wait, or that is not on the current route, or that is below the subsidy's
    // floor now, is planned again. A sent batch stays: its refund is valid on chain.
    const saved: { id: string; batch: MigrationFundingBatch }[] = []
    for (const entry of await this.remaining()) {
      const ids = entry.batch.sourceSelection!
      const direct = entry.batch.direct
      const holds =
        ids.every((id) => available.has(id) && !first.has(id)) &&
        ids.reduce((sum, id) => sum + available.get(id)!, 0n) === BigInt(entry.batch.amount) &&
        (BigInt(entry.batch.exitFee) >= minPayout || !outwaited(entry.batch)) &&
        (route
          ? !!direct &&
            sameAddress(direct.executor ?? "", route.executor) &&
            sameAddress(direct.subsidy, route.subsidy) &&
            BigInt(entry.batch.amount) >= minimumNetAmount
          : !direct)
      if (entry.batch.broadcastTx || holds) saved.push(entry)
      else await o.batches.set(entry.id, { ...entry.batch, abandoned: true })
    }
    const covered = new Set([...first, ...saved.flatMap(({ batch }) => batch.sourceSelection!)])
    let left = candidates.filter((c) => !covered.has(c.id))
    const taken: { day?: number; nonce?: number }[] = [
      ...saved.map(({ batch }) => batch.direct ?? batch),
      ...(opts.reserved ?? []),
    ]
    const open = saved.filter(({ batch }) => !batch.broadcastTx)
    let index = await this.nextIndex()
    for (;;) {
      const selected = selectFrozenBatch({
        ...limits,
        candidates: left,
        minimumNetAmount,
        tip,
      })
      if (!selected) break
      left = left.filter((c) => !selected.ids.includes(c.id))
      let coordinates = migrationSipaCoordinates()
      while (taken.some((t) => t.day === coordinates.day && t.nonce === coordinates.nonce))
        coordinates = migrationSipaCoordinates()
      taken.push(coordinates)
      // A direct batch has no SIPA: its recipient is the commitment the executor deposits under.
      const target = route
        ? await migrationDirectCommitment(this.deposits, coordinates.day, coordinates.nonce)
        : undefined
      const recipient = target
        ? target.recipientCommitment
        : (await this.resolve(coordinates)).sipaAddress
      const batch: MigrationFundingBatch = {
        binding: this.identity,
        recipient,
        amount: String(selected.amount),
        exitFee: String(tip),
        ...(opts.depositFee === undefined ? {} : { depositFee: String(opts.depositFee) }),
        sourceSelection: selected.ids,
        sourceKind: selected.kind,
        fromBlock: String(await o.client.getBlockNumber()),
        createdAt: Date.now(),
        ...(route && target
          ? {
              direct: {
                executor: route.executor,
                subsidy: route.subsidy,
                ...coordinates,
                recipientCommitment: target.recipientCommitment,
              },
            }
          : coordinates),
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
    for (const { id, batch } of order) {
      opts.signal?.throwIfAborted()
      try {
        await this.restore(id, batch.recipient as Address)
      } catch (error) {
        if (!(error instanceof StalePlanError)) throw error
        // Its funds moved while it was proven: the next plan covers what is left of them.
        await o.batches.set(id, { ...batch, abandoned: true })
        if (asksApproval(batch.sourceKind)) {
          if (batch.approved) approved--
          total--
        }
        await opts.onApproval?.(approved, total)
        continue
      }
      if (!batch.approved) {
        await o.batches.set(id, { ...batch, approved: true })
        if (asksApproval(batch.sourceKind)) approved++
      }
      await opts.onApproval?.(approved, total)
    }
  }

  /**
   * Send every planned, unsent batch, one after another: each sponsored send waits for inclusion,
   * since the next spends the subscription note it re-inserts. A send never waits for a refund on
   * L1. Proofs come from memory or a rebuild from saved approvals; this never plans a batch.
   */
  async recoverRemaining(signal?: AbortSignal): Promise<void> {
    const o = this.o
    // L1 refund evidence first: a refunded batch's carrier landed, whatever its receipt says now.
    await this.reconcileRemaining()
    for (const { id, batch } of await this.remaining()) {
      if (batch.broadcastTx) {
        // A carrier not yet included may still spend the note the next send needs: wait for it.
        if (batch.refunded || batch.received) continue
        const receipt = await o.wallet.node.getTxReceipt(TxHash.fromString(batch.broadcastTx))
        if (receipt.executionResult === undefined) return
        // The reconcile above found its refund nullifier unspent.
        if (this.resendDue(batch)) {
          signal?.throwIfAborted()
          let carrier
          try {
            carrier = await this.directCalls(id, batch)
          } catch (error) {
            // Refunded or no longer refundable since the reconcile: nothing to send again.
            if (error instanceof StalePlanError) continue
            throw error
          }
          await this.send(id, batch, carrier.calls, signal, {
            resends: (batch.resends ?? 0) + 1,
            resentAt: Date.now(),
            operation: carrier.operation,
          })
        }
        continue
      }
      signal?.throwIfAborted()
      if (batch.direct) {
        const carrier = await this.directCalls(id, batch)
        await this.send(id, batch, carrier.calls, signal, {
          sentAt: Date.now(),
          operation: carrier.operation,
        })
      } else
        await this.send(id, batch, await this.sipaCalls(id, batch), signal, { sentAt: Date.now() })
    }
    await this.reconcileRemaining()
  }

  /**
   * Whether a sent direct batch's broadcast is sent again: its refund has not executed
   * {@link MIGRATION_RESEND_AFTER_MS} after its last send, and it was sent again fewer than
   * {@link MAX_MIGRATION_RESENDS} times. A batch whose route changed is never sent again here.
   */
  private resendDue(batch: MigrationFundingBatch): boolean {
    const route = this.route
    if (!batch.direct || !route || batch.refunded || batch.received) return false
    if (!sameAddress(batch.direct.subsidy, route.subsidy)) return false
    if ((batch.resends ?? 0) >= MAX_MIGRATION_RESENDS) return false
    const last = batch.resentAt ?? batch.sentAt
    return last !== undefined && Date.now() - last >= MIGRATION_RESEND_AFTER_MS
  }

  /** Sends a batch's carrier under recurring sponsorship and saves its hash with `update`. */
  private async send(
    id: string,
    batch: MigrationFundingBatch,
    innerCalls: Awaited<ReturnType<FrozenMetadataMigrationSource["sipaCalls"]>>,
    signal: AbortSignal | undefined,
    update: Partial<MigrationFundingBatch>,
  ) {
    const o = this.o
    const payload = await buildClaimSponsorPayload({ ...o.registered, innerCalls })
    await o.wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: o.registered.user,
      additionalScopes: [o.registered.user],
      fee: claimFpcSponsoredFee(o.registered.policy, innerCalls),
      onTxHash: async (hash) => {
        signal?.throwIfAborted()
        await o.batches.set(id, { ...batch, ...update, broadcastTx: hash })
      },
    })
  }

  /** A SIPA batch's carrier: its refund's broadcast, then its DepositSIPA's announcement and sweep. */
  private async sipaCalls(id: string, batch: MigrationFundingBatch) {
    const resolved = await this.resolve(batch)
    if (resolved.sipaAddress.toLowerCase() !== batch.recipient.toLowerCase())
      throw new MigrationHaltedError("recipient", "Remaining-funds SIPA changed")
    const { operation } = await this.restore(id, resolved.sipaAddress)
    return [
      ...(await broadcastL1Operation(this.o.broadcaster, operation).request()).calls,
      ...(await migrationDepositCalls(this.deposits, resolved)),
    ]
  }

  /**
   * A direct batch's carrier, sent once a fresh read shows the subsidy pays its relayer: the
   * deposit's announcement to the account on L2, then the refund's broadcast, in one transaction.
   * No SIPA exists; the announcement lets any device of the account find the deposit by its
   * commitment and claim it. A re-send carries the same announcement, with the same salt, and the
   * operation saved at the first send byte for byte, so the relayer sees the same operation id; a
   * batch sent before operations were saved is rebuilt instead. Returns the calls and the operation
   * to save.
   */
  private async directCalls(id: string, batch: MigrationFundingBatch) {
    const operation = batch.operation
      ? savedOperation(batch.operation)
      : (await this.restore(id, batch.recipient as Address)).operation
    await this.o.runtime.assertMigrationReady?.(
      { kind: batch.sourceKind ?? "note", ids: batch.sourceSelection! },
      BigInt(batch.amount),
    )
    const { day, nonce, recipientCommitment } = batch.direct!
    return {
      calls: [
        ...(await migrationDirectAnnouncementCalls(this.deposits, day, nonce, recipientCommitment)),
        ...(await broadcastL1Operation(this.o.broadcaster, operation).request()).calls,
      ],
      operation: saveOperation(operation),
    }
  }

  /**
   * Bring every sent batch up to date from chain evidence. It never signs and never sends. A spent
   * refund nullifier on L1 is the refund, whatever its carrier's receipt says. Funds that reach the
   * source once every batch settled wait for the user's approval.
   */
  async reconcileRemaining(): Promise<void> {
    const o = this.o
    for (const { id, batch } of await this.remaining()) {
      if (!batch.broadcastTx || batch.received) continue
      // The rail's claim of a direct deposit is its receipt and proves its refund.
      if (batch.direct && (await this.settled(batch))) {
        await o.batches.set(id, { ...batch, refunded: true, received: true })
        continue
      }
      if (!batch.refunded) {
        if (!(await o.runtime.refunded(batch.sourceSelection!))) {
          const receipt = await o.wallet.node.getTxReceipt(TxHash.fromString(batch.broadcastTx))
          if (receipt.executionResult === TxExecutionResult.REVERTED)
            throw new MigrationHaltedError(
              "reverted",
              "Remaining-funds broadcast reverted; its saved refund requires attention",
            )
          continue
        }
        await o.batches.set(id, { ...batch, refunded: true })
      }
      // A direct batch waits for the rail's claim, checked above.
      if (batch.direct) continue
      if (await this.settled({ ...batch, refunded: true })) continue
      const resolved = await this.resolve(batch)
      if (await this.deposits.received(resolved.sipaAddress))
        await o.batches.set(id, { ...batch, refunded: true, received: true })
    }
    if ((await this.allSettled()) && (await this.movable(await this.laterMinimum(), true)))
      throw new ApprovalNeededError("More funds reached the old version; approve moving them")
  }

  /** Whether every planned batch has been sent. */
  async remainingSent(): Promise<boolean> {
    return (await this.remaining()).every(({ batch }) => !!batch.broadcastTx)
  }

  private resolve(batch: Pick<MigrationFundingBatch, "day" | "nonce">) {
    if (batch.day === undefined || batch.nonce === undefined)
      throw new Error("Missing remaining-funds coordinates")
    return resolveMigrationDeposit(this.deposits, batch.day, batch.nonce)
  }

  /** Complete once every planned batch settled and a fresh scan finds no affordable remainder. */
  async remainingComplete(): Promise<boolean> {
    if (!(await this.allSettled())) return false
    return !(await this.movable(await this.laterMinimum(), true))
  }
}
