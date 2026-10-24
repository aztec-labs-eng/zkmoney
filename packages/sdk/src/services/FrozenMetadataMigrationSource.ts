import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { TxHash, TxExecutionResult } from "@aztec-labs/stdlib/tx"
import { broadcastL1Operation } from "@oxide/oxide-client/broadcaster_calls.js"
import { buildMigrationOperation } from "@oxide/oxide-client/migration_operation.js"
import type { ExecutorCall } from "@oxide/oxide-lib/executor.js"
import type { BroadcastL1Operation } from "@oxide/oxide-lib/l1_operation_calldata.js"
import { buildMigrationExecutorCall } from "@oxide/oxide-lib/migration_executor.js"
import type { FrozenRefundKind, MigrationFundingBatch, OxideEnvTuple } from "@obsidion/core/types"
import { keccak256, toHex, type Address } from "viem"
import type { ObsidionAccount } from "../obsidion/alpha/account/ObsidionAccount.js"
import type {
  MetadataMigrationServiceOptions,
  MetadataMigrationSource,
  MigrationSourceQuote,
} from "./MetadataMigrationService.js"
import type { TokenService } from "./TokenService.js"
import { buildClaimSponsorPayload } from "../feePaymentMethod/claimSponsoredCall.js"
import { claimFpcSponsoredFee } from "../feePaymentMethod/claimFpcBatchGas.js"
import { ApprovalNeededError, MigrationHaltedError, StalePlanError } from "./metadataMigration.js"
import {
  migrationNotificationCalls,
  migrationSipaCoordinates,
  resolveMigrationDeposit,
  type MigrationDestinationContext,
} from "./migrationDeposit.js"
import type { MigrationFeature } from "./migrationFeature.js"
import type { SelfResolvedSipa } from "./sipaSelfResolve.js"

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

/** Implemented inside the source generation. No source Aztec objects cross this boundary. */
export interface FrozenMigrationRuntime {
  /** Pins the source account, chain, portal, asset, executor and proof generation. */
  identity: string
  /** Validate the source deployment, freeze state, and destination funding asset on chain. */
  validate(destinationAsset: Address): Promise<void>
  /**
   * Fresh source data of the kinds this runtime refunds, excluding nullifiers already refunded on
   * L1. Errors must propagate. `fresh` re-reads what the runtime may memoize between calls.
   */
  candidates(opts?: { fresh?: boolean }): Promise<FrozenRefundCandidates>
  /** Prove this exact selection to `executorCall`. The runtime validates source spentness. */
  build(
    selection: FrozenRefundSelection,
    executorCall: ExecutorCall,
  ): Promise<{
    amount: bigint
    operation: BroadcastL1Operation
  }>
  /** Positive on-chain refund evidence for every selected identifier. */
  refunded(ids: string[]): Promise<boolean>
}

/** The covering note subset is searched exactly over this many of the largest notes. */
const EXACT_COVER_NOTES = 16

/** What a refund offers the relayer that sends it: the migration subsidy pays the relayer instead. */
const RELAYER_TIP = 0n

/** Every refundable amount moves: a direct deposit charges no fee to clear. */
const MINIMUM = 1n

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
 * The next refund batch worth at least `minimumNetAmount`, or none.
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
  const need = o.minimumNetAmount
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
  | "received"
> & {
  runtime: FrozenMigrationRuntime
  destinationAsset: Address
  /**
   * The destination's migration executor for this source portal, and the subsidy that pays its relayer. Without one
   * the source still reads what it holds, but moves nothing.
   */
  migration?: Pick<MigrationFeature, "executor" | "subsidy" | "payoutToken">
  /** Nothing more arrives at deposit address `recipient`: its deposit settled, credited or not. */
  depositSettled?(recipient: Address): Promise<boolean>
}

/** Frozen funds are released only by broadcasts on the destination; no old-L2 transaction. */
export class FrozenMetadataMigrationSource implements MetadataMigrationSource {
  readonly identity: string
  private prepared = new Map<string, Awaited<ReturnType<FrozenMigrationRuntime["build"]>>>()

  constructor(private readonly o: Options) {
    this.identity = keccak256(
      toHex(
        JSON.stringify({
          source: o.runtime.identity,
          executor: o.migration?.executor.toLowerCase(),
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

  /** What the source can refund, read against a validated deployment. */
  private async inventory(fresh = false) {
    await this.o.runtime.validate(this.o.destinationAsset)
    return this.o.runtime.candidates({ fresh })
  }

  async state(): Promise<"frozen" | "empty"> {
    return (await this.inventory()).candidates.length ? "frozen" : "empty"
  }

  /** Whether one batch is worth at least `minimumNetAmount`. */
  async movable(minimumNetAmount: bigint, fresh = false): Promise<boolean> {
    return !!selectFrozenBatch({ ...(await this.inventory(fresh)), minimumNetAmount })
  }

  /** Everything the source holds for the account, dust and waiting deposits included. */
  async holdings(): Promise<bigint> {
    const { candidates, waiting = 0n } = await this.inventory(true)
    return candidates.reduce((sum, c) => sum + BigInt(c.amount), waiting)
  }

  /** Nothing more arrives for a batch: it is received, or its refund's deposit settled. */
  private async settled(batch: MigrationFundingBatch): Promise<boolean> {
    if (batch.received) return true
    return !!batch.refunded && !!(await this.o.depositSettled?.(batch.recipient as Address))
  }

  private async allSettled(): Promise<boolean> {
    for (const { batch } of await this.remaining()) if (!(await this.settled(batch))) return false
    return true
  }

  /** Every batch a run takes, chosen as `prepare` and recovery choose them. */
  async quote(minimums: { first: bigint; later: bigint }): Promise<MigrationSourceQuote> {
    const { candidates, waiting = 0n, ...limits } = await this.inventory()
    // Without an executor for this portal, everything held waits for one.
    if (!this.o.migration) {
      const held = candidates.reduce((sum, c) => sum + BigInt(c.amount), waiting)
      return { movable: 0n, stranded: 0n, waiting: held, batches: 0, approvals: 0 }
    }
    let left = candidates
    let movable = 0n
    let batches = 0
    let approvals = 0
    for (let minimumNetAmount = minimums.first; ; minimumNetAmount = minimums.later) {
      const batch = selectFrozenBatch({ ...limits, candidates: left, minimumNetAmount })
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

  /** Rebuild a saved batch's proof to the executor, depositing under `resolved`'s commitment. */
  async restore(id: string, resolved: SelfResolvedSipa) {
    const recipient = resolved.sipaAddress
    const batch = await this.read(id, recipient)
    const kind = batch.sourceKind ?? "note"
    const ids = batch.sourceSelection!
    await this.o.runtime.validate(this.o.destinationAsset)
    if (await this.o.runtime.refunded(ids))
      throw new StalePlanError("The selected frozen batch has already been refunded")
    // A cached proof must not bypass fresh spentness checks when only part of a selection was
    // refunded elsewhere. The aggregate refunded() check above proves only that ALL were spent.
    const { candidates, maxNotesPerBatch, maxBatchAmount } = await this.o.runtime.candidates()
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
    if (BigInt(batch.exitFee) !== RELAYER_TIP)
      throw new StalePlanError("The saved frozen refund offers a relayer tip")
    const key = this.proofKey(recipient, kind, ids, batch.exitFee)
    const migration = this.o.migration
    if (!migration) throw new Error("This version lists no way to move funds from the old version")
    const executorCall = buildMigrationExecutorCall({
      executor: EthAddress.fromString(migration.executor),
      recipientCommitment: resolved.resolution.recipientHash,
    })
    const built =
      this.prepared.get(key) ?? (await this.o.runtime.build({ kind, ids }, executorCall))
    if (built.amount !== BigInt(batch.amount))
      throw new Error("Restored source proof amount changed")
    const calldata = `0x${built.operation.calldata.toString("hex")}` as const
    // Verify against the deployed source portal and verifier before consuming destination
    // sponsorship, called as the subsidy that forwards it. eth_call discards all effects.
    await this.o.client.call({
      account: migration.subsidy,
      to: built.operation.target.toString() as Address,
      data: calldata,
    })
    this.prepared.set(key, built)
    return {
      netAmount: built.amount - BigInt(batch.exitFee),
      operation: buildMigrationOperation({
        subsidy: EthAddress.fromString(migration.subsidy),
        payoutToken: EthAddress.fromString(migration.payoutToken),
        calldata,
      }),
      asksApproval: asksApproval(kind),
    }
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

  /**
   * Plan every later batch and prove it. Each batch's selection, coordinates and recipient are saved
   * before its approval; the batches still to approve go first, so a refused prompt never waits
   * behind proofs that ask nothing. Re-running it resumes: saved batches keep their ids, coordinates
   * and recipients, and only funds no saved batch covers are planned anew.
   */
  async prepareRemaining(
    minimumNetAmount: bigint,
    opts: {
      /** Coordinates another SIPA of this migration already uses. */
      reserved?: { day: number; nonce: number }[]
      signal?: AbortSignal
      onApproval?: (approved: number, total: number) => Promise<void>
    } = {},
  ): Promise<void> {
    const o = this.o
    // Without an executor the funds wait, as the quote says.
    if (!o.migration) return
    await o.runtime.validate(o.destinationAsset)
    const { candidates, waiting: _, ...limits } = await o.runtime.candidates()
    const available = new Map(candidates.map((c) => [c.id, BigInt(c.amount)]))
    // An unsent batch whose selection lost an id, or that offers a relayer tip, is planned again.
    const saved: { id: string; batch: MigrationFundingBatch }[] = []
    for (const entry of await this.remaining()) {
      const ids = entry.batch.sourceSelection!
      const holds =
        ids.every((id) => available.has(id)) &&
        ids.reduce((sum, id) => sum + available.get(id)!, 0n) === BigInt(entry.batch.amount) &&
        BigInt(entry.batch.exitFee) === RELAYER_TIP
      if (entry.batch.broadcastTx || holds) saved.push(entry)
      else await o.batches.set(entry.id, { ...entry.batch, abandoned: true })
    }
    const covered = new Set(saved.flatMap(({ batch }) => batch.sourceSelection!))
    let left = candidates.filter((c) => !covered.has(c.id))
    const taken = [...saved.map(({ batch }) => batch), ...(opts.reserved ?? [])]
    const open = saved.filter(({ batch }) => !batch.broadcastTx)
    let index = await this.nextIndex()
    for (;;) {
      const selected = selectFrozenBatch({ ...limits, candidates: left, minimumNetAmount })
      if (!selected) break
      left = left.filter((c) => !selected.ids.includes(c.id))
      let coordinates = migrationSipaCoordinates()
      while (taken.some((t) => t.day === coordinates.day && t.nonce === coordinates.nonce))
        coordinates = migrationSipaCoordinates()
      taken.push(coordinates)
      const resolved = await this.resolve(coordinates)
      const batch: MigrationFundingBatch = {
        binding: this.identity,
        recipient: resolved.sipaAddress,
        amount: String(selected.amount),
        exitFee: String(RELAYER_TIP),
        sourceSelection: selected.ids,
        sourceKind: selected.kind,
        fromBlock: String(await o.client.getBlockNumber()),
        createdAt: Date.now(),
        ...coordinates,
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
        await this.restore(id, await this.resolve(batch))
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
        continue
      }
      signal?.throwIfAborted()
      const resolved = await this.resolve(batch)
      if (resolved.sipaAddress.toLowerCase() !== batch.recipient.toLowerCase())
        throw new MigrationHaltedError("recipient", "Remaining-funds SIPA changed")
      const { operation } = await this.restore(id, resolved)
      const innerCalls = [
        ...(await broadcastL1Operation(o.broadcaster, operation).request()).calls,
        ...(await migrationNotificationCalls(this.deposits, resolved)),
      ]
      const payload = await buildClaimSponsorPayload({ ...o.registered, innerCalls })
      await o.wallet.sendTx(payload, {
        from: NO_FROM,
        sendMessagesAs: o.registered.user,
        additionalScopes: [o.registered.user],
        fee: claimFpcSponsoredFee(o.registered.policy, innerCalls),
        onTxHash: async (hash) => {
          signal?.throwIfAborted()
          await o.batches.set(id, { ...batch, broadcastTx: hash, sentAt: Date.now() })
        },
      })
    }
    await this.reconcileRemaining()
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
      if (await this.settled({ ...batch, refunded: true })) continue
      const resolved = await this.resolve(batch)
      if (await this.deposits.received(resolved.sipaAddress))
        await o.batches.set(id, { ...batch, refunded: true, received: true })
    }
    if ((await this.allSettled()) && (await this.movable(MINIMUM, true)))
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
    return !(await this.movable(MINIMUM, true))
  }
}
