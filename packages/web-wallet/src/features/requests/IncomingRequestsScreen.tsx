import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { useContactsDirectory } from "@obsidion/front-core"
import { avatarColors } from "@obsidion/web-ds"
import { requestAmountLabel } from "../../ui/format"
import { declineRequestById } from "../contacts/requestActions"
import { INCOMING_REQUESTS_PATH } from "../payments/paths"
import { IncomingRequestDetailModal } from "./IncomingRequestDetailModal"
import { RequestsUnavailableNotice } from "./RequestsUnavailableNotice"
import {
  REQUEST_EMPTY_COPY,
  RequestGroup,
  RequestListRow,
  RequestsPanel,
  RequestStatus,
  RequestSummaryEntry,
} from "./RequestList"
import { requestMeta, requesterHandle, requestersSummary } from "./nonContactView"
import { useIncomingRequests } from "./useIncomingRequests"
import { useNonContactRequests } from "./useNonContactRequests"

/** A shortcut from the pending activity view when requests from others are waiting. */
export function NonContactRequestsEntry({
  className,
  title = "Requests from others",
}: {
  className?: string
  title?: string
}) {
  const { requests } = useNonContactRequests()
  return requests.length > 0 ? (
    <RequestSummaryEntry
      title={title}
      count={requests.length}
      summary={requestersSummary(requests)}
      icon="receive"
      to={INCOMING_REQUESTS_PATH}
      className={className}
    />
  ) : null
}

export function IncomingRequestsScreen() {
  const navigate = useNavigate()
  const directory = useContactsDirectory()
  const { requests, contactRequests, otherRequests, hydrated, unavailable } = useIncomingRequests()
  const [detailId, setDetailId] = useState<string | null>(null)
  const detail = requests.find((r) => r.id === detailId)
  useEffect(() => {
    if (detailId && !detail) setDetailId(null)
  }, [detailId, detail])
  const decline = (id: string) => void declineRequestById(id).catch(console.warn)
  const groups = [
    { title: "Contacts", requests: contactRequests },
    { title: "Others", requests: otherRequests },
  ]

  return (
    <RequestsPanel
      title="Incoming requests"
      overlays={
        detail && (
          <IncomingRequestDetailModal
            request={detail}
            fromNonContact={otherRequests.some((r) => r.id === detail.id)}
            onClose={() => setDetailId(null)}
            onDecline={() => {
              decline(detail.id)
              setDetailId(null)
            }}
            onSend={() =>
              navigate(`/contacts/${encodeURIComponent(detail.contactTag)}/send`, {
                state: {
                  request: {
                    id: detail.id,
                    tag: detail.contactTag,
                    amount: detail.amount,
                    note: detail.note,
                  },
                },
              })
            }
          />
        )
      }
    >
      {unavailable ? (
        <RequestsUnavailableNotice />
      ) : !hydrated ? (
        <RequestStatus loading>Loading incoming requests…</RequestStatus>
      ) : requests.length === 0 ? (
        <RequestStatus>{REQUEST_EMPTY_COPY.incoming}</RequestStatus>
      ) : (
        groups.map((group) => (
          <RequestGroup key={group.title} title={group.title} count={group.requests.length}>
            {group.requests.map((request) => (
              <RequestListRow
                key={request.id}
                avatar={{ name: request.contactTag, colors: avatarColors(request.contactTag) }}
                title={
                  (group.title === "Contacts"
                    ? directory.lookup(request.contactTag)?.name
                    : undefined) || requesterHandle(request.contactTag)
                }
                meta={requestMeta(request, Date.now())}
                amount={requestAmountLabel(request.amount)}
                onClick={() => setDetailId(request.id)}
                actions={[
                  {
                    title: "Decline",
                    icon: "x",
                    actionStyle: "danger",
                    onClick: () => decline(request.id),
                  },
                ]}
              />
            ))}
          </RequestGroup>
        ))
      )}
    </RequestsPanel>
  )
}
