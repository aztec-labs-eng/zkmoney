import type { Address, Hash } from "viem"
import type { SIPADepositPhase } from "@obsidion/core/types"
import { notElsewhere, type OnNetwork } from "../../types/networkStamp"
import { WalletError, type Failure } from "../errors"
import type {
  OwedBroadcast,
  SIPASweep,
  SipaBroadcast,
  SipaBroadcastWait,
  SipaDeposit,
  SipaSweepRow,
} from "./sipaDeposits"

export const SIPA_DEPOSIT_RECORD_VERSION = 2

export const sipaDepositId = (address: string) => address.toLowerCase()

export type SipaDepositFields = OnNetwork<SipaDeposit>

export type SipaObservation = Partial<
  Omit<SipaDeposit, "sipaAddress" | "claimedInboxIndexes" | "sweeps" | "broadcast">
>

export type SipaDepositEvent =
  | { type: "derived"; fields: SipaDepositFields }
  | { type: "seeded"; fields: SipaDepositFields }
  | { type: "rotationSeeded"; fields: SipaDepositFields }
  | { type: "discovered"; fields: SipaDepositFields }
  | { type: "directBatch"; fields: SipaDepositFields }
  | { type: "imported"; fields: SipaDepositFields }
  | { type: "observed"; fields: SipaObservation; ledger?: SIPASweep }
  | { type: "misfiled" }
  | { type: "republishDue"; at: number }
  | { type: "sweepRowsStamped"; networkId: string; pinned: SipaSweepRow }
  | { type: "claimLanded"; inboxIndex: string; at: number }
  | { type: "claimed"; sweep: SIPASweep; endTime?: number }
  | { type: "shown"; at: number }
  | {
      type: "fundingSent"
      fields: Pick<
        Partial<SipaDeposit>,
        "fundingTxHash" | "walletName" | "walletAddress" | "tokenSymbol" | "funding"
      >
    }
  | { type: "fundingRead"; funding: "plain" }
  | { type: "fundingRead"; funding: "bridge"; lookupUntil?: number }
  | { type: "fundingLookupEnded" }
  | { type: "sweepSent"; txHash: Hash }
  | {
      type: "recoverySent"
      txHash: Hash
      confirmed?: boolean
      token?: { tokenAddress: Address; tokenSymbol?: string; tokenDecimals?: number }
      ifUnsettled?: boolean
    }
  | { type: "recoveryReverted"; txHash: Hash }
  | { type: "reentered" }
  | { type: "broadcastOwed"; address: string; owed: OwedBroadcast; at: number }
  | { type: "broadcastRetry" }
  | { type: "broadcastProving"; operationId: string }
  | { type: "broadcastSent"; tokens: Address[] }
  | { type: "broadcastLanded" }
  | { type: "broadcastFailed"; failure: Failure; at: number }
  | { type: "broadcastDeferred"; until: number; wait?: SipaBroadcastWait }
  | { type: "broadcastInterrupted" }
  | { type: "broadcastAbandoned" }
  | { type: "broadcastRepublish"; sinceBlock: number; at: number }

const SETTLED_PHASES: ReadonlySet<SIPADepositPhase> = new Set(["claimed", "failed", "recovered"])

export function isSettledSipaPhase(phase: SIPADepositPhase): boolean {
  return SETTLED_PHASES.has(phase)
}

const BEFORE_SWEEP: ReadonlySet<SIPADepositPhase> = new Set([
  "resolved",
  "funding",
  "funded",
  "broadcast",
])

const CREATIONS: ReadonlySet<SipaDepositEvent["type"]> = new Set([
  "derived",
  "seeded",
  "rotationSeeded",
  "discovered",
  "directBatch",
  "imported",
])

function createsSipaDeposit(event: SipaDepositEvent): boolean {
  return CREATIONS.has(event.type)
}

export function withSweep(sweeps: readonly SIPASweep[] | undefined, entry: SIPASweep): SIPASweep[] {
  return [...(sweeps ?? []).filter((s) => s.inboxIndex !== entry.inboxIndex), entry].sort((a, b) =>
    BigInt(a.inboxIndex) < BigInt(b.inboxIndex) ? -1 : 1,
  )
}

function stampTerminal(record: SipaDeposit, now: number): SipaDeposit {
  return SETTLED_PHASES.has(record.phase) && !record.endTime ? { ...record, endTime: now } : record
}

function backfill(record: SipaDeposit, event: SipaDepositEvent & { fields: SipaDepositFields }) {
  const { fields } = event
  if (isBroadcastStub(record))
    return {
      version: SIPA_DEPOSIT_RECORD_VERSION,
      ...fields,
      networkId: fields.networkId.toLowerCase(),
      ...(record.slot ? { slot: record.slot } : {}),
      broadcast: record.broadcast,
    }
  const filled: Partial<SipaDeposit> = {}
  if (!record.messageSecret && fields.messageSecret) filled.messageSecret = fields.messageSecret
  if (!record.recipientHash && fields.recipientHash) filled.recipientHash = fields.recipientHash
  if (!record.recoveryAddress && fields.recoveryAddress)
    filled.recoveryAddress = fields.recoveryAddress
  if (!record.origin && fields.origin) filled.origin = fields.origin
  if (!record.intent && fields.intent) filled.intent = fields.intent
  if (!record.slot && fields.slot) filled.slot = fields.slot
  if (event.type === "seeded" && record.registrationFee === undefined && fields.registrationFee)
    filled.registrationFee = fields.registrationFee
  if (event.type === "directBatch" && record.direct && record.direct.expected === undefined)
    filled.direct = { ...record.direct, expected: fields.direct?.expected }
  return Object.keys(filled).length > 0 ? { ...record, ...filled } : undefined
}

function newFunds(record: SipaDeposit, fields: SipaObservation): boolean {
  if (fields.amountAtomic !== undefined && BigInt(fields.amountAtomic) > 0n) return true
  return fields.inboxIndex !== undefined && !record.claimedInboxIndexes?.includes(fields.inboxIndex)
}

function unclaimed(record: SipaDeposit, pending: SipaDeposit["pendingSweeps"]) {
  const claimed = new Set(record.claimedInboxIndexes ?? [])
  const left = pending?.filter((s) => !claimed.has(s.inboxIndex))
  return left?.length ? left : undefined
}

export function sipaSweepFields(sweep: SIPASweep): SipaObservation {
  return {
    inboxIndex: sweep.inboxIndex,
    netAmount: sweep.netAmount,
    ...(sweep.tokenDecimals === undefined ? {} : { amountAtomic: sweep.netAmount }),
    tokenAddress: sweep.tokenAddress,
    rowToken: undefined,
    tokenSymbol: sweep.tokenSymbol,
    tokenDecimals: sweep.tokenDecimals,
    sweepTxHash: sweep.sweepTxHash,
    ...(sweep.fundingTokenSymbol ? { fundingTokenSymbol: sweep.fundingTokenSymbol } : {}),
    fee: sweep.fee,
  }
}

function sweepReorged(record: SipaDeposit): SipaDeposit {
  const last = record.sweeps?.at(-1)
  const kept: SipaDeposit = last ? { ...record, ...sipaSweepFields(last) } : record
  if (/[1-9]/.test(record.heldBalance ?? "")) return { ...kept, phase: "sweeping" }
  if (record.claimedInboxIndexes?.length) return { ...kept, phase: "claimed" }
  return {
    ...record,
    phase: "broadcast",
    amountAtomic: "0",
    netAmount: undefined,
    inboxIndex: undefined,
    sweepTxHash: undefined,
  }
}

function withSweepRows(record: SipaDeposit, pinned: SipaSweepRow): SipaDeposit {
  const row = {
    portal: pinned.portal,
    l2Token: pinned.l2Token,
    tokenAddress: pinned.token.address,
    tokenSymbol: pinned.token.symbol,
    tokenDecimals: pinned.token.decimals,
  }
  const feeOf = (sweep: SIPASweep) =>
    record.fee !== undefined && sweep.inboxIndex === record.inboxIndex ? { fee: record.fee } : {}
  return {
    ...record,
    version: SIPA_DEPOSIT_RECORD_VERSION,
    ...(record.sweeps
      ? { sweeps: record.sweeps.map((sweep) => ({ ...row, ...feeOf(sweep), ...sweep })) }
      : {}),
  }
}

const RETRY_BACKOFF_MS = [30_000, 60_000, 2 * 60_000, 5 * 60_000]

function retryDelay(failures: number): number {
  return RETRY_BACKOFF_MS[Math.min(failures, RETRY_BACKOFF_MS.length) - 1] ?? 0
}

type BroadcastEvent = Extract<SipaDepositEvent, { type: `broadcast${string}` }>

function markFunded(job: SipaBroadcast, at: number): SipaBroadcast {
  if (job.state === "landed" || job.fundedAt !== undefined) return job
  return { ...job, fundedAt: at, retryAt: job.state === "queued" ? undefined : job.retryAt }
}

function markShown(job: SipaBroadcast, at: number): SipaBroadcast {
  if (job.kind === "pool")
    return { ...job, shownAt: job.shownAt ?? at, kind: "deposit", failures: 0, retryAt: undefined }
  return job.shownAt === undefined ? { ...job, shownAt: at } : job
}

function owe(job: SipaBroadcast | undefined, owed: OwedBroadcast, at: number): SipaBroadcast {
  if (!job)
    return { ...owed, createdAt: at, state: owed.operationId ? "sent" : "queued", failures: 0 }
  const seen = owed.shownAt === undefined ? job : markShown(job, owed.shownAt)
  return owed.fundedAt === undefined ? seen : markFunded(seen, owed.fundedAt)
}

function republish(
  record: SipaDeposit,
  { sinceBlock, at }: Extract<BroadcastEvent, { type: "broadcastRepublish" }>,
): SipaBroadcast | undefined {
  const job = record.broadcast
  if (!job)
    return record.origin?.resweepable
      ? owe(
          undefined,
          { kind: "deposit", source: { type: "slot" }, fundedAt: at, republishSince: sinceBlock },
          at,
        )
      : undefined
  return job.state === "landed"
    ? {
        ...job,
        state: "queued",
        republishSince: sinceBlock,
        fundedAt: at,
        failures: 0,
        retryAt: undefined,
        failure: undefined,
        wait: undefined,
        operationId: undefined,
      }
    : markFunded(job, at)
}

function broadcastTransition(
  record: SipaDeposit,
  event: BroadcastEvent,
): SipaBroadcast | null | undefined {
  const job = record.broadcast
  if (event.type === "broadcastOwed") return owe(job, event.owed, event.at)
  if (event.type === "broadcastRepublish") return republish(record, event)
  if (!job) return undefined
  if (job.state === "landed") return undefined
  switch (event.type) {
    case "broadcastRetry":
      return job.state === "queued" && (job.failures > 0 || job.retryAt !== undefined)
        ? { ...job, failures: 0, retryAt: undefined }
        : undefined
    case "broadcastProving":
      return {
        ...job,
        state: "proving",
        retryAt: undefined,
        wait: undefined,
        operationId: event.operationId,
      }
    case "broadcastSent":
      return job.state === "proving" ? { ...job, state: "sent", tokens: event.tokens } : undefined
    case "broadcastLanded":
      return { ...job, state: "landed", retryAt: undefined }
    case "broadcastFailed": {
      const failures = job.failures + 1
      return {
        ...job,
        state: "queued",
        failures,
        failure: event.failure,
        wait: undefined,
        retryAt: event.at + retryDelay(failures),
      }
    }
    case "broadcastDeferred":
      return { ...job, state: "queued", wait: event.wait, retryAt: event.until }
    case "broadcastInterrupted":
      return job.state === "proving" ? { ...job, state: "queued" } : undefined
    case "broadcastAbandoned":
      return null
  }
}

export function broadcastStub(address: string, job: SipaBroadcast): SipaDeposit {
  return {
    sipaAddress: address.toLowerCase() as Address,
    recipientL2Address: "",
    messageSecret: "",
    recipientHash: "",
    recoveryAddress: "",
    l1ChainId: 0,
    amountAtomic: "0",
    tokenSymbol: "",
    phase: "resolved",
    startTime: job.createdAt,
    broadcast: job,
  }
}

function isBroadcastStub(record: SipaDeposit): boolean {
  return record.l1ChainId === 0 && !record.recipientL2Address && !record.messageSecret
}

function withBroadcast(
  record: SipaDeposit,
  job: SipaBroadcast | null | undefined,
): SipaDeposit | undefined {
  if (job === undefined || job === record.broadcast) return undefined
  return { ...record, broadcast: job ?? undefined }
}

export function sipaDepositTransition(
  record: SipaDeposit | undefined,
  event: SipaDepositEvent,
  now: number,
): SipaDeposit | null | undefined {
  if (!record) {
    if (event.type === "broadcastOwed")
      return broadcastStub(event.address, owe(undefined, event.owed, event.at))
    if (!createsSipaDeposit(event) || !("fields" in event)) return undefined
    const fields = event.fields as SipaDepositFields
    if (!fields.networkId)
      throw new WalletError("invariant", `sipaDeposits: ${event.type} carries no network`)
    return stampTerminal(
      {
        version: SIPA_DEPOSIT_RECORD_VERSION,
        ...fields,
        networkId: fields.networkId.toLowerCase(),
      },
      now,
    )
  }
  switch (event.type) {
    case "derived":
    case "seeded":
    case "rotationSeeded":
    case "discovered":
    case "directBatch":
    case "imported":
      return backfill(record, event)
    case "observed": {
      const { phase, ...fields } = event.fields
      const reopens =
        phase !== undefined && SETTLED_PHASES.has(record.phase) && !SETTLED_PHASES.has(phase)
      let next: SipaDeposit = {
        ...record,
        ...fields,
        phase:
          phase === undefined || (reopens && !newFunds(record, event.fields))
            ? record.phase
            : phase,
        ...(event.ledger ? { sweeps: withSweep(record.sweeps, event.ledger) } : {}),
      }
      if ("pendingSweeps" in event.fields) {
        next.pendingSweeps = unclaimed(next, fields.pendingSweeps)
        if (next.phase === "pendingClaim" && !next.pendingSweeps && record.pendingSweeps?.length)
          next = sweepReorged(next)
      }
      if (next.broadcast?.source.type === "slot" && BigInt(next.amountAtomic) > 0n)
        next.broadcast = markFunded(next.broadcast, now)
      return stampTerminal(next, now)
    }
    case "misfiled":
      return maybeMisfiled(record) ? null : undefined
    case "republishDue":
      return { ...record, republishAskedAt: event.at }
    case "sweepRowsStamped":
      return (record.version ?? 1) < SIPA_DEPOSIT_RECORD_VERSION &&
        notElsewhere(record, event.networkId)
        ? withSweepRows(record, event.pinned)
        : undefined
    case "claimLanded":
      return { ...record, claimLanded: { inboxIndex: event.inboxIndex, at: event.at } }
    case "claimed": {
      const index = event.sweep.inboxIndex
      const claimedInboxIndexes = record.claimedInboxIndexes?.includes(index)
        ? record.claimedInboxIndexes
        : [...(record.claimedInboxIndexes ?? []), index]
      const ledgered = {
        ...record,
        claimedInboxIndexes,
        sweeps: withSweep(record.sweeps, event.sweep),
      }
      const newerPending = record.pendingSweeps?.some((s) => BigInt(s.inboxIndex) > BigInt(index))
      const newerClaimed = record.claimedInboxIndexes?.some((i) => BigInt(i) > BigInt(index))
      const next: SipaDeposit = newerPending
        ? ledgered
        : {
            ...ledgered,
            ...(newerClaimed ? {} : sipaSweepFields(event.sweep)),
            ...(event.endTime === undefined || newerClaimed ? {} : { endTime: event.endTime }),
            phase: "claimed",
          }
      next.pendingSweeps = unclaimed(next, record.pendingSweeps)
      return newerPending ? next : stampTerminal(next, now)
    }
    case "shown": {
      const job = record.broadcast && markShown(record.broadcast, event.at)
      const restamped = isUnfundedSipaDeposit(record) ? { ...record, startTime: event.at } : record
      const next = job !== record.broadcast ? { ...restamped, broadcast: job } : restamped
      return next === record ? undefined : next
    }
    case "fundingSent": {
      const defined = Object.entries(event.fields).filter(([, v]) => v !== undefined)
      const job = record.broadcast && markFunded(record.broadcast, now)
      if (defined.length === 0 && job === record.broadcast) return undefined
      return { ...record, ...Object.fromEntries(defined), broadcast: job }
    }
    case "fundingRead": {
      if (record.funding) return undefined
      if (event.funding === "plain") return { ...record, funding: "plain" }
      const { walletAddress, ...rest } = record
      const stamped =
        walletAddress && walletAddress.toLowerCase() !== record.fundingFromAddress?.toLowerCase()
      return {
        ...rest,
        ...(stamped ? { walletAddress } : {}),
        funding: "bridge",
        ...(event.lookupUntil !== undefined ? { fundingLookupUntil: event.lookupUntil } : {}),
      }
    }
    case "fundingLookupEnded": {
      if (record.fundingLookupUntil === undefined) return undefined
      const { fundingLookupUntil: _, ...ended } = record
      return ended
    }
    case "sweepSent": {
      const phase = BEFORE_SWEEP.has(record.phase) ? "sweeping" : record.phase
      if (phase === record.phase && record.sweepTxHash) return undefined
      return { ...record, phase, sweepTxHash: record.sweepTxHash ?? event.txHash }
    }
    case "recoverySent": {
      if (event.ifUnsettled && SETTLED_PHASES.has(record.phase)) return undefined
      const token = Object.fromEntries(
        Object.entries(event.token ?? {}).filter(([, v]) => v !== undefined),
      )
      const phase = event.confirmed ? "recovered" : record.phase
      return stampTerminal({ ...record, ...token, phase, recoveryTxHash: event.txHash }, now)
    }
    case "recoveryReverted":
      return record.recoveryTxHash === event.txHash && record.phase !== "recovered"
        ? { ...record, recoveryTxHash: undefined }
        : undefined
    case "reentered":
      return record.phase === "recovered"
        ? {
            ...record,
            phase: "broadcast",
            amountAtomic: "0",
            recoveryTxHash: undefined,
            endTime: undefined,
          }
        : undefined
    default:
      return withBroadcast(record, broadcastTransition(record, event))
  }
}

export function maybeMisfiled(record: SipaDeposit | null | undefined): record is SipaDeposit {
  return (
    !!record &&
    record.intent === "registration" &&
    !!record.replayed &&
    !record.sweepTxHash &&
    !record.inboxIndex &&
    !record.sweeps?.length
  )
}

export function isUnfundedSipaDeposit(record: SipaDeposit): boolean {
  return (
    (record.phase === "broadcast" || record.phase === "resolved") &&
    BigInt(record.amountAtomic) === 0n &&
    !record.sweepTxHash &&
    !record.inboxIndex
  )
}

export function shownSipaPhase(record: SipaDeposit): SIPADepositPhase {
  return isUnfundedSipaDeposit(record) ? "resolved" : record.phase
}
