/**
 * Mint inputs for recurring-request notices. No producer: the scheduler and the request receiver's
 * mount are the event sources.
 */

import { recurringIntervalLabel } from "../../paymentRequest/recurringSchedule"
import type { RecurringRequest } from "../../storages/RecurringRequestStorage"
import type { PaymentRequest } from "../../storages/RequestStorage"
import type { CreateAppNotificationInput } from "./AppNotificationStore"
import { dollars } from "./TransferReceiveNotificationProducer"

export const RECURRING_REQUEST_PRODUCER_ID = "recurringRequest"

/** Opens Requests on the recurring request. */
export type RecurringRequestNotificationTarget = {
  type: "request.recurring"
  seriesId: string
}

/** A period of a subscribed recurring request fell due: the payer's reminder. */
export function recurringPeriodDueNotificationInput(
  row: PaymentRequest,
  timestampMs: number,
): CreateAppNotificationInput {
  const target: RecurringRequestNotificationTarget = {
    type: "request.recurring",
    seriesId: row.seriesId ?? "",
  }
  return {
    id: `request:due:${row.id.toLowerCase()}`,
    producer: RECURRING_REQUEST_PRODUCER_ID,
    domain: "requests",
    sourceId: row.id.toLowerCase(),
    title: "Payment due",
    description: `${dollars(row.amount)} to @${row.contactTag}`,
    timestampMs,
    systemIcon: "arrow.triangle.2.circlepath",
    severity: "info",
    target,
  }
}

/** Someone asked this wallet for a recurring payment. */
export function recurringRequestReceivedNotificationInput(
  series: RecurringRequest,
  timestampMs: number,
): CreateAppNotificationInput {
  const target: RecurringRequestNotificationTarget = {
    type: "request.recurring",
    seriesId: series.id,
  }
  return {
    id: `request:recurring:${series.id.toLowerCase()}`,
    producer: RECURRING_REQUEST_PRODUCER_ID,
    domain: "requests",
    sourceId: series.id.toLowerCase(),
    title: "Recurring request",
    description: `@${series.contactTag} asks for ${dollars(
      series.amount,
    )}, ${recurringIntervalLabel(series.interval).toLowerCase()}`,
    timestampMs,
    systemIcon: "arrow.triangle.2.circlepath",
    severity: "info",
    target,
  }
}
