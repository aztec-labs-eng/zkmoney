import type { Hex } from "viem"
import {
  isTerminalRegistrationPhase,
  type PendingRegistrationPhase,
  type PendingRegistrationRecord,
  type RegistrationRoute,
  type RegistrationTerms,
  type SubmittedTx,
} from "./registrationRecord"

export type RegistrationStart = Omit<
  PendingRegistrationRecord,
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
  | "firstFundedAt"
  | "fundingTxHash"
  | "sweptAt"
  | "sweepTxHash"
  | "retiredAt"
>

export type RegistrationOutcome = "confirmed" | "taken" | "failed" | "recovery"

export type RegistrationEvent =
  | {
      type: "started"
      record: RegistrationStart
      terms?: RegistrationTerms
      route?: RegistrationRoute
    }
  | { type: "restored"; record: RegistrationStart; terms?: RegistrationTerms }
  | { type: "replaced" }
  | { type: "funded"; fundingTxHash?: Hex }
  | { type: "swept"; txHash: Hex }
  | { type: "fundingSubmitted" | "sweepSubmitted"; tx: SubmittedTx }
  | { type: "submissionFailed"; txHash: Hex }
  | { type: "fundingLanded"; txHash: Hex }
  | {
      type: "refunded"
      txHash: Hex
      amount?: string
      entry?: NonNullable<PendingRegistrationRecord["refundedEntry"]>
    }
  | { type: "broadcastSent" }
  | { type: "predecessorBroadcast"; sipaAddress: string }
  | { type: "broadcastReset" }
  | { type: "termsUpdated"; terms: Partial<RegistrationTerms> }
  | { type: "lapsed" }
  | { type: "closed"; outcome: RegistrationOutcome; tag?: string; nameHash?: Hex }
  | { type: "noticeAcknowledged" }
  | { type: "abandoned" }
  | { type: "tagConfirmed" }
  | { type: "retried" }
  | { type: "derived"; lands: boolean }

export interface RegistrationChange {
  record: PendingRegistrationRecord
  first: readonly (keyof PendingRegistrationRecord)[]
}

const TERMINAL_EVENTS: ReadonlySet<RegistrationEvent["type"]> = new Set([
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

const hasCustody = (r: PendingRegistrationRecord) =>
  r.fundedAt !== undefined || r.sweptAt !== undefined
const swept = (r: PendingRegistrationRecord) =>
  r.sweptAt !== undefined || r.sweepTxHash !== undefined

function opened(
  event: Extract<RegistrationEvent, { type: "started" }>,
  now: number,
): PendingRegistrationRecord {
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

export const LINK_BINDING = [
  "paylinkFunded",
  "paylinkId",
  "paylinkDeposit",
  "paylinkPastUser",
  "paylinkAmount",
  "paylinkSender",
  "paylinkBlocked",
  "proverTip",
  "speed",
  "withdrawalFee",
] as const

function renewed(
  previous: RegistrationTerms | undefined,
  terms: RegistrationTerms,
): RegistrationTerms {
  const bound = previous?.paylinkFunded === true && terms.paylinkFunded === undefined
  const kept = bound
    ? Object.fromEntries(
        LINK_BINDING.filter((key) => previous[key] !== undefined).map((key) => [
          key,
          previous[key],
        ]),
      )
    : {}
  return {
    ...kept,
    ...terms,
    ...(previous?.earnedExpected || terms.earnedExpected ? { earnedExpected: true } : {}),
  }
}

function next(
  record: PendingRegistrationRecord | undefined,
  event: RegistrationEvent,
  now: number,
): PendingRegistrationRecord | undefined {
  if (event.type === "started") {
    if (!record) return opened(event, now)
    if (!isTerminalRegistrationPhase(record.phase))
      return event.terms ? { ...record, terms: renewed(record.terms, event.terms) } : undefined
    const { refunds, tagConfirmed } = record
    return {
      ...opened(event, now),
      ...(refunds ? { refunds } : {}),
      ...(tagConfirmed ? { tagConfirmed } : {}),
    }
  }
  if (event.type === "restored") {
    if (record) return undefined
    const restored = opened({ type: "started", record: event.record, terms: event.terms }, now)
    return { ...restored, broadcast: true, tagConfirmed: true }
  }
  if (!record) return undefined
  if (isTerminalRegistrationPhase(record.phase) && !TERMINAL_EVENTS.has(event.type))
    return undefined
  switch (event.type) {
    case "replaced":
      return { ...record, phase: "replaced" }
    case "funded":
      if (record.phase !== "awaiting_deposit") return undefined
      return {
        ...record,
        phase: "funded",
        fundedAt: record.fundedAt ?? now,
        firstFundedAt: record.firstFundedAt ?? record.fundedAt ?? now,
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
        firstFundedAt: record.firstFundedAt ?? record.fundedAt ?? now,
      }
    case "fundingSubmitted":
      return { ...record, submittedFunding: event.tx }
    case "sweepSubmitted":
      return { ...record, submittedSweep: event.tx }
    case "fundingLanded":
      if (record.submittedFunding?.txHash !== event.txHash) return undefined
      return { ...record, submittedFunding: undefined }
    case "submissionFailed": {
      const funding = record.submittedFunding?.txHash === event.txHash
      const sweep = record.submittedSweep?.txHash === event.txHash
      if (!funding && !sweep) return undefined
      return {
        ...record,
        ...(funding ? { submittedFunding: undefined } : {}),
        ...(sweep ? { submittedSweep: undefined } : {}),
      }
    }
    case "refunded": {
      const txHashes = record.refunds?.txHashes ?? []
      const amounts = record.refunds?.amounts ?? {}
      const isNew = !txHashes.includes(event.txHash)
      const sized =
        event.amount !== undefined && !(event.txHash in amounts)
          ? { ...amounts, [event.txHash]: event.amount }
          : undefined
      let out: PendingRegistrationRecord = record
      if (isNew || sized) {
        const kept = sized ?? amounts
        out = {
          ...out,
          refunds: {
            txHashes: isNew ? [...txHashes, event.txHash] : txHashes,
            ...(Object.keys(kept).length > 0 ? { amounts: kept } : {}),
          },
          ...(isNew ? { submittedFunding: undefined } : {}),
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
        notice: { ...record.notice, acknowledged: true },
      }
    case "tagConfirmed":
      return record.tagConfirmed ? undefined : { ...record, tagConfirmed: true }
    case "retried":
      return { ...record, retries: record.retries + 1 }
    case "derived":
      if (event.lands)
        return record.retiredAt === undefined ? undefined : { ...record, retiredAt: undefined }
      return record.retiredAt === undefined && !swept(record)
        ? { ...record, retiredAt: now }
        : undefined
  }
}

export function registrationTransition(
  record: PendingRegistrationRecord | undefined,
  event: RegistrationEvent,
  now: number,
): RegistrationChange | undefined {
  let changed = next(record, event, now)
  if (!changed) return undefined
  if (isTerminalRegistrationPhase(changed.phase) && changed.endTime === undefined)
    changed = { ...changed, endTime: now }
  const after = changed
  const first = (Object.keys(after) as (keyof PendingRegistrationRecord)[]).filter(
    (key) => after[key] !== undefined && record?.[key] === undefined,
  )
  return { record: after, first }
}
