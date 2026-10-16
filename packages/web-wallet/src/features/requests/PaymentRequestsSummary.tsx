import { INCOMING_REQUESTS_PATH, OUTGOING_REQUESTS_PATH } from "../payments/paths"
import { REQUEST_EMPTY_COPY, RequestStatus, RequestSummaryEntry } from "./RequestList"
import { RequestsUnavailableNotice } from "./RequestsUnavailableNotice"
import { useIncomingRequests } from "./useIncomingRequests"
import { useOutgoingRequests } from "./useOutgoingRequests"

export function PaymentRequestsSummary() {
  const incoming = useIncomingRequests()
  const outgoing = useOutgoingRequests()
  const incomingCount = incoming.requests.length
  const outgoingCount = outgoing.requests.length
  const unavailable = incoming.unavailable || outgoing.unavailable
  const hydrated = incoming.hydrated && outgoing.hydrated
  const emptyCopy =
    incomingCount === 0 && outgoingCount === 0
      ? REQUEST_EMPTY_COPY.all
      : incomingCount === 0
      ? REQUEST_EMPTY_COPY.incoming
      : outgoingCount === 0
      ? REQUEST_EMPTY_COPY.outgoing
      : undefined

  return (
    <>
      {unavailable ? (
        <RequestsUnavailableNotice direction="all" />
      ) : !hydrated ? (
        <RequestStatus loading>Loading requests…</RequestStatus>
      ) : (
        emptyCopy && <RequestStatus>{emptyCopy}</RequestStatus>
      )}
      {incomingCount > 0 && (
        <RequestSummaryEntry
          title="Incoming requests"
          count={incomingCount}
          icon="receive"
          to={INCOMING_REQUESTS_PATH}
        />
      )}
      {outgoingCount > 0 && (
        <RequestSummaryEntry
          title="Outgoing requests"
          count={outgoingCount}
          icon="send"
          to={OUTGOING_REQUESTS_PATH}
        />
      )}
      {(incomingCount > 0 || outgoingCount > 0) && (
        <div
          className="ww-send-or ww-payment-methods-separator zkm-type-caption-med"
          role="separator"
          aria-label="Payment methods"
        >
          <hr className="ww-divider" aria-hidden />
          <span aria-hidden>Payment methods</span>
          <hr className="ww-divider" aria-hidden />
        </div>
      )}
    </>
  )
}
