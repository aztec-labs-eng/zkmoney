import {
  duePeriodCount,
  formatDateLabel,
  nextDueAt,
  recurringIntervalLabel,
  type PaymentRequest,
  type RecurringRequest,
} from "@obsidion/front-core"
import type { RecurringStatus } from "@obsidion/sdk"
import { requestAmountLabel } from "../../../ui/format"

/** What the person can do with a series: send it again, or one of the answers. */
export type SeriesAction = "resend" | RecurringStatus

export interface PeriodView {
  id: string
  index: number
  dueLabel: string
  status: PaymentRequest["status"]
  txHash?: string
  /** The payee can share an Ethereum link for this period. */
  linkable: boolean
}

export interface RecurringSeriesView {
  id: string
  direction: RecurringRequest["direction"]
  contactTag: string
  amountLabel: string
  cadence: string
  statusLabel: string
  /** "12 payments", "Until stopped" or "Until Mar 1, 2027". */
  lengthLabel: string
  startLabel: string
  nextDueLabel?: string
  paidCount: number
  /** Periods due and still unpaid. */
  unpaidCount: number
  /** Newest first. */
  periods: PeriodView[]
  actions: SeriesAction[]
}

function statusLabel(series: RecurringRequest, ended: boolean): string {
  const who = `@${series.contactTag}`
  if (series.status === "cancelled")
    return series.direction === "outgoing" ? "Stopped" : `Stopped by ${who}`
  if (series.status === "declined")
    return series.direction === "outgoing" ? `Declined by ${who}` : "Declined"
  if (ended) return "Ended"
  if (series.direction === "outgoing")
    return series.status === "active" ? "Active" : `Waiting for ${who}`
  return series.status === "active" ? "Subscribed" : "Not subscribed"
}

function actionsFor(series: RecurringRequest): SeriesAction[] {
  if (series.status === "declined" || series.status === "cancelled") return []
  if (series.direction === "outgoing") {
    return series.status === "pending" ? ["resend", "cancelled"] : ["cancelled"]
  }
  return series.status === "pending" ? ["subscribed", "declined"] : ["declined"]
}

/** One series with its stored period rows, for the list row and the detail sheet. */
export function recurringSeriesView(
  series: RecurringRequest,
  rows: readonly PaymentRequest[],
  now: number = Date.now(),
): RecurringSeriesView {
  const own = rows
    .filter(
      (r) => r.seriesId?.toLowerCase() === series.id.toLowerCase() && r.periodIndex !== undefined,
    )
    .sort((a, b) => b.periodIndex! - a.periodIndex!)
  const live = series.status === "pending" || series.status === "active"
  const next = live ? nextDueAt(series, now) : undefined
  const ended = live && next === undefined && duePeriodCount(series, now) > 0
  const lengthLabel =
    series.count !== undefined
      ? `${series.count} ${series.count === 1 ? "payment" : "payments"}`
      : series.endsAt !== undefined
      ? `Until ${formatDateLabel(series.endsAt)}`
      : "Until stopped"
  return {
    id: series.id,
    direction: series.direction,
    contactTag: series.contactTag,
    amountLabel: requestAmountLabel(series.amount),
    cadence: recurringIntervalLabel(series.interval),
    statusLabel: statusLabel(series, ended),
    lengthLabel,
    startLabel: formatDateLabel(series.startAt),
    ...(next !== undefined && { nextDueLabel: formatDateLabel(next) }),
    paidCount: own.filter((r) => r.status === "fulfilled").length,
    unpaidCount: own.filter((r) => r.status === "pending").length,
    periods: own.map((r) => ({
      id: r.id,
      index: r.periodIndex!,
      dueLabel: formatDateLabel(r.createdAt),
      status: r.status,
      ...(r.fulfillmentTxHash && { txHash: r.fulfillmentTxHash }),
      linkable: r.direction === "outgoing" && r.status === "pending",
    })),
    actions: actionsFor(series),
  }
}

/** "Monthly · payment 3 of 12" for a period row; undefined for a one-off request. */
export function periodLabel(
  row: Pick<PaymentRequest, "seriesId" | "periodIndex">,
  series: Pick<RecurringRequest, "interval" | "count"> | undefined,
): string | undefined {
  if (row.periodIndex === undefined || !series) return undefined
  const of = series.count !== undefined ? ` of ${series.count}` : ""
  return `${recurringIntervalLabel(series.interval)} · payment ${row.periodIndex + 1}${of}`
}
