/**
 * Pure logic for recurring requests: the payee's new series, its best-effort XMTP announce, and
 * each side's answer. Deps are injected so vitest covers it without a client. The local store is
 * authoritative; delivery never blocks or undoes a local change.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import {
  RECURRING_REQUEST_MAX_PERIODS,
  type RecurringInterval,
  type RecurringStatus,
} from "@obsidion/sdk"
import type {
  RecurringRequest,
  RecurringRequestStatus,
  RecurringRequestStorage,
  RequestBroadcaster,
} from "@obsidion/front-core"
import { parseUnits } from "viem"
import { parseAmount } from "../../../ui/format"

export type RepeatChoice = "once" | "weekly" | "biweekly" | "monthly"

export const REPEAT_CHOICES: ReadonlyArray<{ value: RepeatChoice; label: string }> = [
  { value: "once", label: "Once" },
  { value: "weekly", label: "Weekly" },
  { value: "biweekly", label: "Every 2 weeks" },
  { value: "monthly", label: "Monthly" },
]

export const REPEAT_INTERVALS: Record<Exclude<RepeatChoice, "once">, RecurringInterval> = {
  weekly: { unit: "week", every: 1 },
  biweekly: { unit: "week", every: 2 },
  monthly: { unit: "month", every: 1 },
}

/** Blank is "until stopped"; otherwise a whole number of payments the series allows. */
export function parsePaymentCount(text: string): number | undefined | null {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  if (!/^\d+$/.test(trimmed)) return null
  const n = Number(trimmed)
  return n >= 1 && n <= RECURRING_REQUEST_MAX_PERIODS ? n : null
}

/**
 * The first period's due time for a `yyyy-mm-dd` start. Today starts now. A later day starts at
 * local noon, which is the same calendar day in UTC for every common time zone.
 */
export function startAtFor(day: string, now: Date = new Date()): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!match) return null
  const start = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12)
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12)
  if (start.getTime() < today.getTime()) return null
  return start.getTime() === today.getTime() ? now.getTime() : start.getTime()
}

/** Local `yyyy-mm-dd` of `date`, the value a date input takes. */
export function dayInputValue(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** A pending outgoing series, or null when the amount does not parse positive. */
export function newOutgoingSeries(
  contactTag: string,
  amountText: string,
  decimals: number,
  schedule: {
    interval: RecurringInterval
    startAt: number
    count?: number
    note?: string
    tokenAddress?: string
    networkId?: string
  },
  now: number = Date.now(),
): RecurringRequest | null {
  const amount = parseAmount(amountText)
  if (!Number.isFinite(amount) || amount <= 0) return null
  let amountAtomic: string
  try {
    amountAtomic = parseUnits(amountText.trim(), decimals).toString()
  } catch {
    return null
  }
  if (amountAtomic === "0") return null
  const note = schedule.note?.trim()
  return {
    // A field: each period's request id derives from it.
    id: Fr.random().toString(),
    direction: "outgoing",
    contactTag,
    amount,
    asset: WALLET_TOKEN_SYMBOL,
    amountAtomic,
    tokenDecimals: decimals,
    ...(schedule.tokenAddress && { tokenAddress: schedule.tokenAddress }),
    ...(schedule.networkId && { networkId: schedule.networkId }),
    interval: schedule.interval,
    startAt: schedule.startAt,
    ...(schedule.count !== undefined && { count: schedule.count }),
    ...(note && { note }),
    status: "pending",
    createdAt: now,
  }
}

export interface AnnounceSeriesDeps {
  broadcaster: Pick<RequestBroadcaster, "announceRecurring">
  resolveXmtpAddress(tag: string): Promise<string | null>
  requesterTag: string
  networkId: string
  token: { address: string; symbol?: string; decimals: number }
}

/** Best-effort announce of a stored outgoing series: whether it reached the payer. Never throws. */
export async function announceSeries(
  series: RecurringRequest,
  deps: AnnounceSeriesDeps,
): Promise<boolean> {
  try {
    const xmtpAddress = await deps.resolveXmtpAddress(series.contactTag)
    if (!xmtpAddress) return false
    const status = await deps.broadcaster.announceRecurring({
      recipientXmtpAddress: xmtpAddress,
      seriesId: series.id,
      requesterTag: deps.requesterTag,
      amountAtomic: series.amountAtomic,
      token: deps.token,
      networkId: deps.networkId,
      note: series.note,
      interval: series.interval,
      startAt: series.startAt,
      count: series.count,
      endsAt: series.endsAt,
    })
    return status.status === "sent"
  } catch (err) {
    console.warn("[recurringRequestFlow] announce failed", err)
    return false
  }
}

/** What each answer does locally, and which side may give it. */
const ANSWERS: Record<
  RecurringStatus,
  { local: RecurringRequestStatus; by: RecurringRequest["direction"] }
> = {
  subscribed: { local: "active", by: "incoming" },
  declined: { local: "declined", by: "incoming" },
  cancelled: { local: "cancelled", by: "outgoing" },
}

export interface AnswerSeriesDeps {
  store: Pick<RecurringRequestStorage, "findById" | "applyStatus">
  /** Null when no XMTP client runs here: the local change still applies. */
  broadcaster: Pick<RequestBroadcaster, "signalRecurringStatus"> | null
  resolveXmtpAddress(tag: string): Promise<string | null>
  networkId: string
}

/**
 * The payer subscribes or declines; the payee cancels. The store's guard applies the change, then
 * the other side hears it best-effort. Returns whether the local change applied.
 */
export async function answerSeries(
  id: string,
  answer: RecurringStatus,
  deps: AnswerSeriesDeps,
): Promise<boolean> {
  const series = await deps.store.findById(id)
  if (!series || series.direction !== ANSWERS[answer].by) return false
  const { applied } = await deps.store.applyStatus(id, ANSWERS[answer].local)
  if (!applied || !deps.broadcaster) return applied
  try {
    const xmtpAddress = await deps.resolveXmtpAddress(series.contactTag)
    if (xmtpAddress) {
      await deps.broadcaster.signalRecurringStatus({
        recipientXmtpAddress: xmtpAddress,
        seriesId: id,
        networkId: series.networkId ?? deps.networkId,
        status: answer,
      })
    }
  } catch (err) {
    console.warn("[recurringRequestFlow] status signal failed", err)
  }
  return true
}
