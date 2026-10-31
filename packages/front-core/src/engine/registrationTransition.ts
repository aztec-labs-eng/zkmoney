import type { Hex } from "viem"
import {
  isTerminalRegistrationPhase,
  type PendingRegistrationPhase,
  type PendingRegistrationRecord,
} from "../core/services/registration"

/** How the tag was got. `invite` and `past_user` confirm it on their own. */
export const REGISTRATION_ROUTES = ["random", "paid", "invite", "past_user", "ticket"] as const

export type RegistrationRoute = (typeof REGISTRATION_ROUTES)[number]

/** Whether the route settles the tag with no keep-or-choose step. */
export const routeConfirmsTag = (route: RegistrationRoute | undefined): boolean =>
  route !== undefined && route !== "random" && route !== "paid"

/**
 * What a NameClaim told the user about their reservation, and what the wallet decided on it since.
 * The claim itself is never kept: it is re-requestable.
 */
export interface RegistrationTerms {
  /** End of the reservation, unix seconds: the claim server's hold. Past it, the deposit needs a
   *  fresh quote. The NameClaim itself stays valid longer; the wallet holds the user to the hold. */
  deadline: number
  /** Signed-terms amounts (decimal wei); absent when the claim carried none and the contract's
   *  immutable schedule prices the floor. */
  fee?: string
  minDeposit?: string
  /** The signed schedule is the reduced one: the tag price is waived and `fee` is the relayer's
   *  sweep fee. Stored, not derived, so pre-terms records stay readable. Absent where no signed
   *  schedule has named a kind, which is not the same as one signed on the standard schedule. */
  feeWaived?: boolean
  /** A paylink's golden ticket bought this schedule; the link's claim funds the SIPA. */
  paylinkFunded?: boolean
  /** The link pays the signed deposit as quoted: no ticket priced it, so a renewal it covers keeps
   *  it bound. */
  paylinkDeposit?: boolean
  /** The link's note, base units, and its creator's tag: a review names them once the link reads
   *  as claimed and its note no longer can. */
  paylinkAmount?: string
  paylinkSender?: string
  /** That link, as `linkIdentity` names it: never the fragment, whose secret spends the link. Only
   *  a stashed marker for this link continues the signup, on Home or on the pending step. */
  paylinkId?: string
  /** The last re-sign quoted a schedule the link cannot pay. The link stays this registration's,
   *  and nothing claims it, until a re-sign quotes a ticket again or the registration is
   *  abandoned. */
  paylinkBlocked?: boolean
  /** The prover tip the link's burn carries, base units, as the review committed it. */
  proverTip?: string
  /** The speed the review committed; a later review starts from it. */
  speed?: "standard" | "faster"
  /** Campaign expectation, distinct from the signer's authoritative waiver. Survives reopening. */
  earnedExpected?: boolean
  /** The deposit seen at the SIPA, base units as a decimal string; the sweep empties the address
   *  so the feed keeps the number from here. */
  depositAmount?: string
}

/** A ticket signup: a link's ticket bought the terms, and the link's claim funds the address. */
export const isTicketSignup = (terms: RegistrationTerms | undefined): boolean =>
  terms?.paylinkFunded === true && !!terms.paylinkId

/** Refunds confirmed off the address. `amounts` sizes each, registration-token units. */
export interface RegistrationRefunds {
  txHashes: Hex[]
  amounts?: Record<string, string>
}

/** One registration SIPA's record, keyed by its lowercase address. */
export interface RegistrationRecord
  extends Omit<PendingRegistrationRecord, "fee" | "beneficiary" | "nextAttemptAt"> {
  fee: string
  beneficiary: Hex
  terms?: RegistrationTerms
  /** The user settled on the tag: the address may be broadcast. Final. */
  tagConfirmed?: true
  route?: RegistrationRoute
  refunds?: RegistrationRefunds
  /** `recovery`: the account holds a name no local source maps. `acknowledged`: the user saw the
   *  loss, or chose it. */
  notice?: { recovery?: true; acknowledged?: true }
  /** The quote ran out with the deposit still owed. */
  lapsedAt?: number
}

/** What a session commits a new record from; the transition sets its phase and counters. */
export type RegistrationStart = Omit<
  RegistrationRecord,
  | "phase"
  | "broadcast"
  | "retries"
  | "startTime"
  | "endTime"
  | "terms"
  | "route"
  | "tagConfirmed"
  | "refunds"
  | "notice"
  | "lapsedAt"
  | "fundedAt"
  | "fundingTxHash"
  | "sweptAt"
  | "sweepTxHash"
>

export type RegistrationOutcome = "confirmed" | "taken" | "failed" | "recovery"

/** What changes a registration record. */
export type RegistrationEvent =
  | {
      type: "started"
      record: RegistrationStart
      terms?: RegistrationTerms
      route?: RegistrationRoute
    }
  /** An earned-quote replacement or a moved derivation closed the address. */
  | { type: "replaced" }
  | { type: "funded"; fundingTxHash?: Hex }
  | { type: "swept"; txHash: Hex }
  | { type: "sweepSent"; txHash: Hex }
  /** A refund off the address; `entry` is the wallet entry it bought, when it bought one. */
  | {
      type: "refunded"
      txHash: Hex
      amount?: string
      entry?: NonNullable<RegistrationRecord["refundedEntry"]>
    }
  | { type: "broadcastSent" }
  /** The account's closed record at `sipaAddress` used the one-shot rail after this one opened. */
  | { type: "predecessorBroadcast"; sipaAddress: string }
  /** An expired quote's retry publishes the address again. */
  | { type: "broadcastReset" }
  | { type: "termsUpdated"; terms: Partial<RegistrationTerms> }
  | { type: "lapsed" }
  /** The Registry settled the name. `tag` and `nameHash` name the one the account holds instead. */
  | { type: "closed"; outcome: RegistrationOutcome; tag?: string; nameHash?: Hex }
  | { type: "noticeAcknowledged" }
  | { type: "abandoned" }
  | { type: "tagConfirmed" }
  | { type: "retried" }

/** A changed record, and the fields this event set for the first time. */
export interface RegistrationChange {
  record: RegistrationRecord
  first: readonly (keyof RegistrationRecord)[]
}

/** The events a closed record still takes. */
const TERMINAL_EVENTS = new Set<RegistrationEvent["type"]>([
  "started",
  "broadcastSent",
  "noticeAcknowledged",
  "refunded",
])

const CLOSES: Record<RegistrationOutcome, PendingRegistrationPhase> = {
  confirmed: "confirmed",
  taken: "failed_taken",
  failed: "failed_terminal",
  recovery: "confirmed",
}

const hasCustody = (r: RegistrationRecord) => r.fundedAt !== undefined || r.sweptAt !== undefined
const swept = (r: RegistrationRecord) => r.sweptAt !== undefined || r.sweepTxHash !== undefined

function opened(
  event: Extract<RegistrationEvent, { type: "started" }>,
  now: number,
): RegistrationRecord {
  return {
    ...event.record,
    ...(event.terms ? { terms: event.terms } : {}),
    ...(event.route ? { route: event.route } : {}),
    phase: "awaiting_deposit",
    broadcast: false,
    retries: 0,
    startTime: now,
  }
}

function next(
  record: RegistrationRecord | undefined,
  event: RegistrationEvent,
  now: number,
): RegistrationRecord | undefined {
  if (event.type === "started") {
    if (!record) return opened(event, now)
    if (!isTerminalRegistrationPhase(record.phase))
      return event.terms ? { ...record, terms: event.terms } : undefined
    // A closed address started again reopens; what the chain told about the address stays.
    const { refunds, tagConfirmed } = record
    return {
      ...opened(event, now),
      ...(refunds ? { refunds } : {}),
      ...(tagConfirmed ? { tagConfirmed } : {}),
    }
  }
  if (!record) return undefined
  if (isTerminalRegistrationPhase(record.phase) && !TERMINAL_EVENTS.has(event.type))
    return undefined
  switch (event.type) {
    case "replaced":
      return { ...record, phase: "failed_terminal" }
    case "funded":
      if (record.phase !== "awaiting_deposit") return undefined
      return {
        ...record,
        phase: "funded",
        fundedAt: record.fundedAt ?? now,
        ...(event.fundingTxHash ? { fundingTxHash: event.fundingTxHash } : {}),
      }
    case "swept":
      if (record.sweptAt !== undefined) return undefined
      return {
        ...record,
        phase: "funded",
        sweptAt: now,
        sweepTxHash: record.sweepTxHash ?? event.txHash,
        fundedAt: record.fundedAt ?? now,
      }
    case "sweepSent":
      return record.sweepTxHash ? undefined : { ...record, sweepTxHash: event.txHash }
    case "refunded": {
      const txHashes = record.refunds?.txHashes ?? []
      const amounts = record.refunds?.amounts ?? {}
      const isNew = !txHashes.includes(event.txHash)
      const sized =
        event.amount !== undefined && !(event.txHash in amounts)
          ? { ...amounts, [event.txHash]: event.amount }
          : undefined
      let out: RegistrationRecord = record
      if (isNew || sized) {
        const kept = sized ?? amounts
        out = {
          ...out,
          refunds: {
            txHashes: isNew ? [...txHashes, event.txHash] : txHashes,
            ...(Object.keys(kept).length > 0 ? { amounts: kept } : {}),
          },
        }
      }
      if (event.entry && !swept(record)) {
        out = { ...out, refundedEntry: event.entry }
        if (!isTerminalRegistrationPhase(record.phase) && hasCustody(record))
          out = { ...out, phase: "awaiting_deposit", fundedAt: undefined, fundingTxHash: undefined }
      }
      return out === record ? undefined : out
    }
    case "broadcastSent":
      return record.broadcast ? undefined : { ...record, broadcast: true }
    case "predecessorBroadcast":
      if (record.replaced?.broadcastSpent) return undefined
      return {
        ...record,
        replaced: {
          sipaAddress: record.replaced?.sipaAddress ?? event.sipaAddress,
          refunded: record.replaced?.refunded ?? false,
          broadcastSpent: true,
        },
      }
    case "broadcastReset":
      if (!record.broadcast || hasCustody(record) || swept(record)) return undefined
      return { ...record, broadcast: false }
    case "termsUpdated":
      return { ...record, terms: { deadline: 0, ...record.terms, ...event.terms } }
    case "lapsed":
      if (record.lapsedAt !== undefined || record.phase !== "awaiting_deposit" || swept(record))
        return undefined
      return { ...record, lapsedAt: now }
    case "closed":
      return {
        ...record,
        phase: CLOSES[event.outcome],
        ...(event.tag ? { tag: event.tag } : {}),
        ...(event.nameHash ? { nameHash: event.nameHash } : {}),
        ...(event.outcome === "recovery" ? { notice: { ...record.notice, recovery: true } } : {}),
      }
    case "noticeAcknowledged": {
      const failed = record.phase === "failed_taken" || record.phase === "failed_terminal"
      if (record.notice?.acknowledged || !(failed || record.notice?.recovery)) return undefined
      return { ...record, notice: { ...record.notice, acknowledged: true } }
    }
    case "abandoned":
      if (hasCustody(record)) return undefined
      return {
        ...record,
        phase: "failed_terminal",
        // The user chose this exit, so it is not also reported back to them as a loss.
        notice: { ...record.notice, acknowledged: true },
      }
    case "tagConfirmed":
      return record.tagConfirmed ? undefined : { ...record, tagConfirmed: true }
    case "retried":
      return { ...record, retries: record.retries + 1 }
  }
}

/**
 * The one place a registration record changes: the next record with the fields this event set for
 * the first time, or `undefined` to leave it as it is. Entering a closed phase stamps `endTime`
 * once. A closed record takes only `TERMINAL_EVENTS`.
 */
export function registrationTransition(
  record: RegistrationRecord | undefined,
  event: RegistrationEvent,
  now: number,
): RegistrationChange | undefined {
  let changed = next(record, event, now)
  if (!changed) return undefined
  if (isTerminalRegistrationPhase(changed.phase) && changed.endTime === undefined)
    changed = { ...changed, endTime: now }
  const after = changed
  const first = (Object.keys(after) as (keyof RegistrationRecord)[]).filter(
    (key) => after[key] !== undefined && record?.[key] === undefined,
  )
  return { record: after, first }
}
