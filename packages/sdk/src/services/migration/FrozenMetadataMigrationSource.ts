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

export interface MetadataMigrationSourceOptions
  extends Omit<MigrationDestinationContext, "node" | "recipient" | "recoveryAccount"> {
  wallet: MetadataMigrationServiceOptions["wallet"]
  account: ObsidionAccount
  owner: Address
  source: { tuple: OxideEnvTuple; tokenService: TokenService }
  tokenService: TokenService
  registered: MetadataMigrationServiceOptions["registered"]
  batches: {
    get(id: string): Promise<MigrationFundingBatch | undefined>
    set(id: string, batch: MigrationFundingBatch): Promise<void>
  }
}

export interface FrozenRefundCandidate {
  id: string
  amount: string
  kind: FrozenRefundKind
  owner?: string
  leafIndex?: string
}

export interface FrozenRefundSelection {
  kind: FrozenRefundKind
  ids: string[]
}

export interface FrozenRefundCandidates {
  maxNotesPerBatch: number
  maxBatchAmount: bigint
  candidates: FrozenRefundCandidate[]
  waiting?: bigint
}

export interface MigrationExecutorRoute {
  executor: Address
  subsidy: Address
  payoutToken: Address
  sourcePortal: Address
  destinationPortal: Address
  operationExecutor: Address
}

export type FrozenRefundRecipient = Address | { recipientCommitment: Hex }

export interface RefundedDeposit {
  leafIndex: string
  amount: string
}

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

export function migrationSubsidyCode(reason: string): ErrorCode {
  if (reason.includes("not frozen")) return "migration.sourceOpen"
  if (reason.includes("below the subsidy minimum")) return "migration.amountBelowMinimum"
  if (reason.includes("price feed")) return "migration.priceStale"
  if (reason.includes("balance")) return "migration.subsidyLow"
  if (reason.includes("pays nothing")) return "migration.subsidyPaused"
  return "migration.subsidyUnavailable"
}

export class MigrationSubsidyNotReadyError extends Error {
  readonly codes: ErrorCode[]

  constructor(readonly reasons: string[]) {
    super(reasons.join("; "))
    this.codes = [...new Set(reasons.map(migrationSubsidyCode))]
    this.name = "MigrationSubsidyNotReadyError"
  }
}

export interface FrozenMigrationRuntime {
  identity: string
  readonly migration?: MigrationExecutorRoute
  validate(destinationAsset: Address): Promise<void>
  candidates(opts?: { fresh?: boolean }): Promise<FrozenRefundCandidates>
  build(
    selection: FrozenRefundSelection,
    recipient: FrozenRefundRecipient,
    relayerTip: bigint,
  ): Promise<{
    amount: bigint
    operation: BroadcastL1Operation
  }>
  refunded(ids: string[]): Promise<boolean>
  assertMigrationReady?(selection: FrozenRefundSelection, amount: bigint): Promise<void>
  minimumMigratedAmount?(opts?: { fresh?: boolean }): Promise<bigint>
}

const EXACT_COVER_NOTES = 16

type Note = { id: string; amount: bigint }

const largestFirst = (a: Note, b: Note) =>
  a.amount === b.amount ? (a.id < b.id ? -1 : 1) : a.amount > b.amount ? -1 : 1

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
  runtime: FrozenMigrationRuntime
  destinationAsset: Address
  directDepositClaimed?(recipientCommitment: Hex): Promise<bigint>
  reservedCoordinates?(): Promise<{ day: number; nonce: number }[]>
  approvalPass?<T>(step: () => Promise<T>): Promise<T>
  approvalsOnly?(): boolean
}

const TX_AMOUNT_CAP_ABI = parseAbi(["function TX_AMOUNT_CAP() view returns (uint256)"])

export const MIGRATION_RESEND_AFTER_MS = 2 * 60 * 60 * 1000

export const MAX_MIGRATION_RESENDS = 3

export const MAX_MIGRATION_ANNOUNCEMENTS = 5

type CarrierState = "pending" | "failed" | "included"
type SponsorGate = (
  step: (operationId?: string, sent?: (txHash: string) => Promise<void>) => Promise<void>,
) => Promise<void>

type Receipt = { status?: TxStatus; executionResult?: TxExecutionResult }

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

function late(batch: MigrationFundingBatch) {
  const last = batch.resentAt ?? batch.sentAt
  return last !== undefined && Date.now() - last >= MIGRATION_RESEND_AFTER_MS
}

function onL1(receipt: Receipt): boolean {
  return (
    receipt.executionResult === TxExecutionResult.SUCCESS &&
    (receipt.status === TxStatus.CHECKPOINTED ||
      receipt.status === TxStatus.PROVEN ||
      receipt.status === TxStatus.FINALIZED)
  )
}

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

export class FrozenMetadataMigrationSource implements MetadataMigrationSource {
  readonly identity: string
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

  private async batchMinimum(): Promise<bigint> {
    const least = (await this.o.runtime.minimumMigratedAmount?.()) ?? 0n
    return least > 0n ? least : 1n
  }

  private destinationCap?: Promise<bigint>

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

  private async inventory(fresh = false) {
    await this.o.runtime.validate(this.o.destinationAsset)
    return this.candidates({ fresh })
  }

  async state(): Promise<"frozen" | "empty"> {
    if ((await this.inventory()).candidates.length) return "frozen"
    return (await this.sentAny()) ? "frozen" : "empty"
  }

  private async sentAny(): Promise<boolean> {
    for (let index = 0; ; index++) {
      const batch = await this.o.batches.get(`remaining-${index}`)
      if (!batch) return false
      if (!batch.abandoned && batch.broadcastTx) return true
    }
  }

  async movable(fresh = false): Promise<boolean> {
    const candidates = await this.inventory(fresh)
    return !!selectFrozenBatch({ ...candidates, minimumAmount: await this.batchMinimum() })
  }

  async holdings(): Promise<bigint> {
    const { candidates, waiting = 0n } = await this.inventory(true)
    return candidates.reduce((sum, c) => sum + BigInt(c.amount), waiting)
  }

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

  private async allAnnounced(): Promise<boolean> {
    for (const { id, batch } of await this.remaining()) {
      if (batch.announced) continue
      if (!(await this.sentStates(batch)).announced) return false
      await this.o.batches.set(id, { ...batch, announced: true })
    }
    return true
  }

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

  private onRoute(batch: MigrationFundingBatch): boolean {
    const direct = batch.direct
    return (
      !!direct &&
      sameAddress(direct.executor ?? "", this.route.executor) &&
      sameAddress(direct.subsidy, this.route.subsidy)
    )
  }

  async restore(id: string, recipient: Address) {
    const batch = await this.read(id, recipient)
    const kind = batch.sourceKind ?? "note"
    const ids = batch.sourceSelection!
    const target = await this.directRecipient(batch)
    await this.o.runtime.validate(this.o.destinationAsset)
    if (await this.o.runtime.refunded(ids))
      throw new StalePlanError("The selected frozen batch has already been refunded")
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

  private assertOperationOnRoute(operation: BroadcastL1Operation) {
    if (!sameAddress(operation.target.toString(), this.route.subsidy))
      throw new Error("The refund's operation does not call the route's migration subsidy")
    if (!sameAddress(operation.payoutToken.toString(), this.route.payoutToken))
      throw new Error("The refund's operation does not pay out in the route's payout token")
  }

  private async validateOperation(operation: BroadcastL1Operation) {
    this.assertOperationOnRoute(operation)
    await this.o.client.call({
      account: this.o.owner,
      to: this.route.sourcePortal,
      data: `0x${operation.calldata.toString("hex")}`,
    })
  }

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

  private async rebound(batch: MigrationFundingBatch): Promise<MigrationFundingBatch> {
    if (!(await this.ownsDeposit(batch)))
      throw new MigrationHaltedError("recipient", "Direct deposit commitment changed")
    return { ...batch, binding: this.identity }
  }

  private async nextIndex() {
    for (let index = 0; ; index++)
      if (!(await this.o.batches.get(`remaining-${index}`))) return index
  }

  async prepareRemaining(
    opts: {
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
    await o.runtime.minimumMigratedAmount?.({ fresh: true })
    const minimumAmount = await this.batchMinimum()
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

  async recoverRemaining(signal?: AbortSignal, gate?: MigrationSendGate): Promise<void> {
    await this.reconcileBatches()
    await this.resendDueBatches(signal, true, gate)
    await this.assertNoNewFunds()
    for (const { id, batch } of await this.remaining()) {
      if (batch.broadcastTx) {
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

  private resendDue(batch: MigrationFundingBatch, failed: boolean): boolean {
    if (batch.refunded || batch.received || !batch.broadcastTx || !batch.direct) return false
    if (!this.onRoute(batch)) return false
    if ((batch.resends ?? 0) >= MAX_MIGRATION_RESENDS) return false
    return failed || late(batch)
  }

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
              if (await this.stillNeedsRepair(id, batch, state)) await step(...args)
            })
        : gate
      while (this.resendDue(batch, state === "failed") && (rebuild || batch.operation)) {
        signal?.throwIfAborted()
        let carrier
        try {
          carrier = await this.carrier(id, batch)
        } catch (error) {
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

  async reconcileRemaining(signal?: AbortSignal, gate?: MigrationSendGate): Promise<void> {
    await this.reconcileBatches()
    if (await this.resendDueBatches(signal, false, gate))
      throw new MigrationHaltedError(
        "reverted",
        "A remaining-funds broadcast or announcement failed on every send; its batch requires attention",
      )
    await this.assertNoNewFunds()
  }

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

  private async assertNoNewFunds(): Promise<void> {
    if ((await this.allSettled()) && (await this.movable(true)))
      throw new ApprovalNeededError("More funds reached the old version; approve moving them")
  }

  async remainingSent(): Promise<boolean> {
    return (await this.remaining()).every(({ batch }) => !!batch.broadcastTx)
  }

  async remainingComplete(): Promise<boolean> {
    if (!(await this.allSettled()) || !(await this.allAnnounced())) return false
    return !(await this.movable(true))
  }

  observeSubmitted(sendStarted: boolean): Promise<SubmittedFundsState> {
    return this.submittedBatches(sendStarted)
  }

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
    if (this.resendDue(batch, carrier === "failed") && batch.operation) return "repair"
    return carrier === "failed" ? "unknown" : "waiting"
  }
}
