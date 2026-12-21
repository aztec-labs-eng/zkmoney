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
  VerifiedAuthorization,
  VerifiedBroadcast,
  VerifiedRail,
  VerifiedWitness,
} from "./sipaDeposits"

/** The record schema the transition writes: version 2 stamps each sweep with the row it settled on. */
export const SIPA_DEPOSIT_RECORD_VERSION = 2

/** A record's id: its lowercase address. */
export const sipaDepositId = (address: string) => address.toLowerCase()

/** A new record, whole: `phase` is the one it starts in. */
export type SipaDepositFields = OnNetwork<SipaDeposit>

/**
 * What an observation may set: everything but the claim ledger, which only `claimed` writes, and
 * the broadcasts.
 */
export type SipaObservation = Partial<
  Omit<SipaDeposit, "sipaAddress" | "claimedInboxIndexes" | "sweeps" | "broadcast" | "verified">
>

/**
 * What changes a SIPA deposit record. Creation events make a record only when none exists; on one
 * that does they fill empty fields.
 */
export type SipaDepositEvent =
  /** This wallet derived the address: a hand-out, a pool fill or a request link. */
  | { type: "derived"; fields: SipaDepositFields }
  /** A registration's claim inputs, with its fee. */
  | { type: "seeded"; fields: SipaDepositFields }
  /** A backup passkey rotation's funding address. */
  | { type: "rotationSeeded"; fields: SipaDepositFields }
  /** An event, a stray sweep or a resolver payment named an address with no record here. */
  | { type: "discovered"; fields: SipaDepositFields }
  /** An upgrade batch's direct deposit; `expected` fills in on an existing record once. */
  | { type: "directBatch"; fields: SipaDepositFields }
  /** Read off another database's records. */
  | { type: "imported"; fields: SipaDepositFields }
  /** What a pass read on chain. `ledger` is a claimed sweep's entry, filed in inbox order. */
  | { type: "observed"; fields: SipaObservation; ledger?: SIPASweep }
  /** A replayed registration record that turned out to be a user operation's: it goes. */
  | { type: "misfiled" }
  /** The pass asked for the funded, overdue address to be published again. */
  | { type: "republishDue"; at: number }
  /** Version 1 sweeps all settled on the one bridge `pinned` names. */
  | { type: "sweepRowsStamped"; networkId: string; pinned: SipaSweepRow }
  /** A sweep's claim landed in the PXE; the record reads `claimed` once the balance holds it. */
  | { type: "claimLanded"; inboxIndex: string; at: number }
  /** A sweep's claim settled; `endTime` dates a replayed deposit at its sweep. */
  | { type: "claimed"; sweep: SIPASweep; endTime?: number }
  /** The address was handed out now: an unfunded record's clock restarts. */
  | { type: "shown"; at: number }
  /** This device's funding transfer confirmed. */
  | {
      type: "fundingSent"
      fields: Pick<
        Partial<SipaDeposit>,
        "fundingTxHash" | "walletName" | "walletAddress" | "tokenSymbol" | "funding"
      >
    }
  /**
   * What funded the address: a plain transfer or a bridge's fill. Set once. `lookupUntil` is set
   * where the bridge may still name the origin call of the fill.
   */
  | { type: "fundingRead"; funding: "plain" }
  | { type: "fundingRead"; funding: "bridge"; lookupUntil?: number }
  /** The bridge named the fill's origin call, disagreed with the fill, or never answered. */
  | { type: "fundingLookupEnded" }
  /** A sweep this wallet sent, or one the registration's detection saw. */
  | { type: "sweepSent"; txHash: Hash }
  /**
   * A recovery's hash, saved before its receipt and again once `confirmed`, with the token it moved
   * when known. `ifUnsettled` leaves a record a sync settled meanwhile as it is.
   */
  | {
      type: "recoverySent"
      txHash: Hash
      confirmed?: boolean
      token?: { tokenAddress: Address; tokenSymbol?: string; tokenDecimals?: number }
      ifUnsettled?: boolean
    }
  /** The recovery `txHash` reverted. */
  | { type: "recoveryReverted"; txHash: Hash }
  /** A refunded registration address takes a new deposit. */
  | { type: "reentered" }
  /** The address's broadcast is owed. One already owed keeps its progress; shown and funded move on. */
  | { type: "broadcastOwed"; address: string; owed: OwedBroadcast; at: number }
  /** The user asked for another try: clears a queued broadcast's backoff and failure count. */
  | { type: "broadcastRetry" }
  | { type: "broadcastProving"; operationId: string }
  /** The attempt's Operation holds the proven tx's hash, saved before the node takes the tx. */
  | { type: "broadcastSent" }
  | { type: "broadcastLanded" }
  /** The attempt failed: back to the queue after a backoff. */
  | { type: "broadcastFailed"; failure: Failure; at: number }
  /** Not possible yet: tried again at `until`. */
  | { type: "broadcastDeferred"; until: number; wait?: SipaBroadcastWait }
  /** A page stopped mid-attempt, before its hash was saved: owed again. */
  | { type: "broadcastInterrupted" }
  /** Nothing is left to publish: the broadcast leaves the record. */
  | { type: "broadcastAbandoned" }
  /** Paid again or overdue: the broadcast is owed again, landing only at or after `sinceBlock`. */
  | { type: "broadcastRepublish"; sinceBlock: number; at: number }
  /** A verified address is authorized again, under a new Operation. */
  | {
      type: "verifiedAuthorizing"
      authorization: Pick<VerifiedAuthorization, "operationId" | "deadline" | "maxAmount">
    }
  /** The sweep of the authorization sent by `authorization` is broadcast under a new Operation. */
  | {
      type: "verifiedBroadcasting"
      authorization: string
      witness: VerifiedWitness
      operationId: string
    }
  /** A verified step's Operation settled. */
  | { type: "verifiedSettled"; operationId: string }
  /** A reorg dropped a settled verified step's tx: the step is owed again. */
  | { type: "verifiedDropped"; operationId: string }

/**
 * Phases with nothing left to observe: the deposit is credited (`claimed`), abandoned (`failed`), or
 * pulled back out on L1 (`recovered`).
 */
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

/** Whether `event` makes a record where none exists. */
function createsSipaDeposit(event: SipaDepositEvent): boolean {
  return CREATIONS.has(event.type)
}

/**
 * The sweep a portal deposit is a part of: its transaction and portal. A portal may credit one sweep
 * in several parts, each a deposit with an inbox index of its own.
 */
export const sipaSweepKey = (txHash: string, portal: string | undefined) =>
  `${txHash.toLowerCase()}:${portal?.toLowerCase() ?? ""}`

/** Ledger or pending entries grouped by the sweep each is a part of, in order. */
export function sipaSweeps<T extends { sweepTxHash: string; portal?: string }>(
  entries: readonly T[],
): T[][] {
  const sweeps = new Map<string, T[]>()
  for (const entry of entries) {
    const key = sipaSweepKey(entry.sweepTxHash, entry.portal)
    sweeps.set(key, [...(sweeps.get(key) ?? []), entry])
  }
  return [...sweeps.values()]
}

/**
 * What each part of the sweep `index` is a part of credited, claimed or pending, by inbox index.
 * Empty when the record holds no sweep at `index`.
 */
export function sipaSweepParts(
  record: Pick<SipaDeposit, "sweeps" | "pendingSweeps">,
  index: string | undefined,
): Map<string, bigint> {
  // The ledger's entry wins over a pending one at the same index.
  const entries = [
    ...(record.pendingSweeps ?? []).map((s) => ({ ...s, credit: s.amount })),
    ...(record.sweeps ?? []).map((s) => ({ ...s, credit: s.netAmount })),
  ]
  const parts = new Map<string, bigint>()
  const own = entries.find((s) => s.inboxIndex === index)
  if (!own) return parts
  const sweep = sipaSweepKey(own.sweepTxHash, own.portal)
  for (const s of entries)
    if (sipaSweepKey(s.sweepTxHash, s.portal) === sweep) parts.set(s.inboxIndex, BigInt(s.credit))
  return parts
}

/** The ledger with `entry` in place of any earlier entry at its inbox index, in inbox order. */
export function withSweep(sweeps: readonly SIPASweep[] | undefined, entry: SIPASweep): SIPASweep[] {
  return [...(sweeps ?? []).filter((s) => s.inboxIndex !== entry.inboxIndex), entry].sort((a, b) =>
    BigInt(a.inboxIndex) < BigInt(b.inboxIndex) ? -1 : 1,
  )
}

/** The first terminal entry's time sticks. */
function stampTerminal(record: SipaDeposit, now: number): SipaDeposit {
  return SETTLED_PHASES.has(record.phase) && !record.endTime ? { ...record, endTime: now } : record
}

/** The fields an existing record lacks, from a creation event. */
function backfill(record: SipaDeposit, event: SipaDepositEvent & { fields: SipaDepositFields }) {
  const { fields } = event
  // A record that only held a broadcast becomes the one created, keeping the broadcast and slot.
  if (isBroadcastStub(record))
    return {
      version: SIPA_DEPOSIT_RECORD_VERSION,
      ...fields,
      networkId: fields.networkId.toLowerCase(),
      ...(record.slot ? { slot: record.slot } : {}),
      ...(fields.verified ? {} : { broadcast: record.broadcast }),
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

/** Evidence of funds new to a settled record: a balance, or a sweep it has not claimed. */
function newFunds(record: SipaDeposit, fields: SipaObservation): boolean {
  if (fields.amountAtomic !== undefined && BigInt(fields.amountAtomic) > 0n) return true
  return fields.inboxIndex !== undefined && !record.claimedInboxIndexes?.includes(fields.inboxIndex)
}

/** `pending` without the sweeps the record has claimed. */
function unclaimed(record: SipaDeposit, pending: SipaDeposit["pendingSweeps"]) {
  const claimed = new Set(record.claimedInboxIndexes ?? [])
  const left = pending?.filter((s) => !claimed.has(s.inboxIndex))
  return left?.length ? left : undefined
}

/**
 * The record fields that read as `sweep`, in the units of the token it credited. A funding token
 * the sweep does not name leaves the record's.
 */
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

/**
 * A pass dropped the record's last pending sweep as reorged away: nothing is left to claim, so it
 * reads as what the SIPA holds now.
 */
function sweepReorged(record: SipaDeposit): SipaDeposit {
  // The record reads as its latest sweep: the last one the ledger holds.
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
  // The record's fee is its latest sweep's; no older sweep's fee is known.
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

/** Wait before the next attempt after `failures` failed ones. A broadcast never stops retrying. */
function retryDelay(failures: number): number {
  return RETRY_BACKOFF_MS[Math.min(failures, RETRY_BACKOFF_MS.length) - 1] ?? 0
}

type BroadcastEvent = Extract<SipaDepositEvent, { type: `broadcast${string}` }>

/** Funds are waiting on it: a broadcast backing off runs at once. */
function markFunded(job: SipaBroadcast, at: number): SipaBroadcast {
  if (job.state === "landed" || job.fundedAt !== undefined) return job
  return { ...job, fundedAt: at, retryAt: job.state === "queued" ? undefined : job.retryAt }
}

/**
 * The user saw the address: a pool broadcast, landed or not, becomes theirs and leaves the pool,
 * with none of the pool's failures.
 */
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

/**
 * The relayer sweeps an address once per publish, so its broadcast is owed again: a landed one
 * reopens, an owed one moves to the front. A resweepable address with none owes one its record
 * rebuilds, which the executor drops if the record no longer deploys there; any other publishes
 * only from the inputs its own device signed.
 */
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

/**
 * A broadcast's next state: `null` when it leaves the record, `undefined` when it stays as it is.
 * A landed broadcast is final but for a republish; only a proving one is sent.
 */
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
      return job.state === "proving" ? { ...job, state: "sent" } : undefined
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

/** The newest inbox index of `record`'s sweeps, claimed or not. */
export function newestSweep(
  record: Pick<SipaDeposit, "inboxIndex" | "claimedInboxIndexes" | "pendingSweeps" | "sweeps">,
): bigint | undefined {
  const indexes = [
    record.inboxIndex,
    ...(record.claimedInboxIndexes ?? []),
    ...(record.pendingSweeps ?? []).map((s) => s.inboxIndex),
    ...(record.sweeps ?? []).map((s) => s.inboxIndex),
  ]
  let newest: bigint | undefined
  for (const index of indexes)
    if (index !== undefined && (newest === undefined || BigInt(index) > newest))
      newest = BigInt(index)
  return newest
}

/** Whether `record` was swept after `broadcast` was sent. */
export function sweptSince(
  record: Parameters<typeof newestSweep>[0],
  broadcast: VerifiedBroadcast,
): boolean {
  const swept = newestSweep(record)
  return swept !== undefined && (broadcast.after === undefined || swept > BigInt(broadcast.after))
}

type VerifiedEvent = Extract<SipaDepositEvent, { type: `verified${string}` }>

/**
 * A verified address's next authorizations, `undefined` when the event does not apply. A broadcast
 * goes under the newest authorized authorization, which a failed newer one leaves live, a settle
 * or a drop finds its step on any, and a step reopens only once a reorg drops its tx, or for a
 * landed broadcast that `record` was swept after, which is sent again. A new authorization drops
 * those past their deadline; an earlier deadline than the newest's is a stale one.
 */
function verifiedTransition(
  record: SipaDeposit,
  rail: VerifiedRail,
  event: VerifiedEvent,
  now: number,
): VerifiedRail | undefined {
  const { authorizations } = rail
  const newest = authorizations.at(-1)
  const replaced = (from: VerifiedAuthorization, next: VerifiedAuthorization) => ({
    ...rail,
    authorizations: authorizations.map((a) => (a === from ? next : a)),
  })
  switch (event.type) {
    case "verifiedAuthorizing": {
      const { operationId, deadline, maxAmount } = event.authorization
      if (
        deadline * 1000 <= now ||
        (newest && deadline < newest.deadline) ||
        authorizations.some((a) => a.operationId === operationId)
      )
        return undefined
      return {
        ...rail,
        authorizations: [
          ...authorizations.filter((a) => a.deadline * 1000 > now),
          { operationId, deadline, maxAmount },
        ],
      }
    }
    case "verifiedBroadcasting": {
      const { witness, operationId } = event
      const target = authorizations.filter((a) => a.authorized).at(-1)
      const job = target?.[witness]
      if (
        !target ||
        target.operationId !== event.authorization ||
        (job?.landed && !sweptSince(record, job)) ||
        job?.operationId === operationId ||
        // A log witness is stale once an Outbox one exists.
        (witness === "log" && target.outbox)
      )
        return undefined
      const after = newestSweep(record)
      return replaced(target, {
        ...target,
        [witness]: { operationId, ...(after !== undefined && { after: after.toString() }) },
      })
    }
    case "verifiedSettled": {
      for (const authorization of authorizations) {
        if (authorization.operationId === event.operationId)
          return authorization.authorized
            ? undefined
            : replaced(authorization, { ...authorization, authorized: true })
        for (const witness of ["log", "outbox"] as const) {
          const job = authorization[witness]
          if (job?.operationId === event.operationId)
            return job.landed
              ? undefined
              : replaced(authorization, { ...authorization, [witness]: { ...job, landed: true } })
        }
      }
      return undefined
    }
    case "verifiedDropped": {
      for (const authorization of authorizations) {
        if (authorization.operationId === event.operationId) {
          if (!authorization.authorized) return undefined
          const { authorized: _, ...unsent } = authorization
          return replaced(authorization, unsent)
        }
        for (const witness of ["log", "outbox"] as const) {
          const job = authorization[witness]
          if (job?.operationId === event.operationId) {
            if (!job.landed) return undefined
            const { landed: _, ...open } = job
            return replaced(authorization, { ...authorization, [witness]: open })
          }
        }
      }
      return undefined
    }
  }
}

/**
 * A record that holds only `job`: the broadcast of an address with no deposit record yet. Nothing
 * observes it until a creation event fills it in.
 */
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

/** A record holding only its broadcast: `broadcastStub`'s chain id is no chain's. */
function isBroadcastStub(record: SipaDeposit): boolean {
  return record.l1ChainId === 0 && !record.recipientL2Address && !record.messageSecret
}

/** `record` with `job` as its broadcast. */
function withBroadcast(
  record: SipaDeposit,
  job: SipaBroadcast | null | undefined,
): SipaDeposit | undefined {
  if (job === undefined || job === record.broadcast) return undefined
  return { ...record, broadcast: job ?? undefined }
}

/**
 * The one place a SIPA deposit record changes: the next record, `undefined` to leave it as it is,
 * or `null` to remove it.
 * - Creation events make a record only when none exists, stamped with its lowercase network.
 * - Leaving `claimed`, `failed` or `recovered` takes new funds; entering one stamps `endTime` once.
 */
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
      // A sender paid an address whose broadcast is still owed: it moves to the front.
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
      // The record reads as its latest sweep, as that sweep's latest part: a newer sweep, or another
      // part of this one, still pending keeps it pending, and a newer sweep already claimed keeps its
      // fields.
      const sweep = sipaSweepKey(event.sweep.sweepTxHash, event.sweep.portal)
      const part = (s: { sweepTxHash: string; portal?: string }) =>
        sipaSweepKey(s.sweepTxHash, s.portal) === sweep
      const parts = ledgered.sweeps.filter(part)
      const newerPending = record.pendingSweeps?.some(
        (s) => s.inboxIndex !== index && (BigInt(s.inboxIndex) > BigInt(index) || part(s)),
      )
      const newerClaimed = record.claimedInboxIndexes?.some(
        (i) => BigInt(i) > BigInt(index) && !parts.some((s) => s.inboxIndex === i),
      )
      const next: SipaDeposit = newerPending
        ? ledgered
        : {
            ...ledgered,
            ...(newerClaimed ? {} : sipaSweepFields(parts.at(-1)!)),
            ...(event.endTime === undefined || newerClaimed ? {} : { endTime: event.endTime }),
            phase: "claimed",
          }
      next.pendingSweeps = unclaimed(next, record.pendingSweeps)
      return newerPending ? next : stampTerminal(next, now)
    }
    case "shown": {
      const job = record.broadcast && markShown(record.broadcast, event.at)
      const verified =
        record.verified?.shownAt === undefined && record.verified
          ? { ...record.verified, shownAt: event.at }
          : record.verified
      const restamped = isUnfundedSipaDeposit(record) ? { ...record, startTime: event.at } : record
      const next =
        job !== record.broadcast || verified !== record.verified
          ? { ...restamped, broadcast: job, verified }
          : restamped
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
      // The scan backfilled the wallet from the transfer's sender, which was the bridge's relayer.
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
    case "verifiedAuthorizing":
    case "verifiedBroadcasting":
    case "verifiedDropped":
    case "verifiedSettled": {
      const verified = record.verified && verifiedTransition(record, record.verified, event, now)
      return verified ? { ...record, verified } : undefined
    }
    default:
      return record.verified ? undefined : withBroadcast(record, broadcastTransition(record, event))
  }
}

/**
 * A replayed record discovery may have filed under the wrong address, never swept. A registration's:
 * a user operation's event reads as a registration until its clone is swept, and a registration's
 * own sweep settles the question; stray funds sent to the address do not. A plain deposit's that
 * holds nothing: its event's verified address is the one in use.
 */
export function maybeMisfiled(record: SipaDeposit | null | undefined): record is SipaDeposit {
  if (!record?.replayed || record.sweepTxHash || record.inboxIndex || record.sweeps?.length)
    return false
  if (record.intent === "registration") return true
  return !record.intent && !record.verified && BigInt(record.amountAtomic) === 0n
}

/**
 * A deposit address that was derived and broadcast but never paid. Opening Add funds publishes one
 * whether or not the visitor goes on to send anything, and discovery records it at
 * `amountAtomic: "0"`. Publishing an address is not an incoming payment, so it must neither sit in
 * the feed as "Pending" nor spin under the bell. Any evidence that funds arrived (a nonzero amount,
 * a sweep, an advanced phase) shows the row.
 */
export function isUnfundedSipaDeposit(record: SipaDeposit): boolean {
  return (
    (record.phase === "broadcast" || record.phase === "resolved") &&
    BigInt(record.amountAtomic) === 0n &&
    !record.sweepTxHash &&
    !record.inboxIndex
  )
}

/** The phase a deposit shows: an address nobody has sent to yet awaits funds, whatever its phase. */
export function shownSipaPhase(record: SipaDeposit): SIPADepositPhase {
  return isUnfundedSipaDeposit(record) ? "resolved" : record.phase
}
