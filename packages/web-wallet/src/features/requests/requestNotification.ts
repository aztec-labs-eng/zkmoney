import type { CreateAppNotificationInput, PaymentRequest } from "@obsidion/front-core"
import { requestAmountLabel } from "../../ui/format"

/** Bell entry for a new request. A tap opens the requester's page, where the request card is. */
export function requestReceivedNotificationInput(
  request: PaymentRequest,
): CreateAppNotificationInput {
  const tag = `@${request.contactTag}`
  return {
    id: `request:received:${request.id}`,
    producer: "requestReceived",
    domain: "requests",
    sourceId: request.id,
    title: "Payment request",
    description:
      request.amount > 0
        ? `${tag} requested ${requestAmountLabel(request.amount)}`
        : `${tag} sent you a request`,
    timestampMs: request.createdAt,
    systemIcon: "dollarsign.arrow.circlepath",
    severity: "info",
    target: { type: "request.received", contactId: request.contactTag },
  }
}
