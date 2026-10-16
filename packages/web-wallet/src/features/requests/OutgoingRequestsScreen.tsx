import { useEffect, useState } from "react"
import { useAssetContext, useContactsDirectory } from "@obsidion/front-core"
import { avatarColors } from "@obsidion/web-ds"
import { requestAmountLabel } from "../../ui/format"
import { RequestDetailModal } from "../contacts/RequestDetailModal"
import { remindRequestById } from "../contacts/requestActions"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { CancelRequestLinkModal } from "./CancelRequestLinkModal"
import {
  REQUEST_EMPTY_COPY,
  RequestGroup,
  RequestListRow,
  RequestsPanel,
  RequestStatus,
} from "./RequestList"
import { RequestsUnavailableNotice } from "./RequestsUnavailableNotice"
import { SharePaylinkModal } from "./SharePaylinkModal"
import { requestMeta, requesterHandle } from "./nonContactView"
import { useOutgoingRequests } from "./useOutgoingRequests"

type Detail = { id: string; action: "view" | "cancel" | "remove" }

export function OutgoingRequestsScreen() {
  const directory = useContactsDirectory()
  const { tokenService } = useAssetContext()
  const { requests, contactRequests, linkRequests, hydrated, unavailable } = useOutgoingRequests()
  const [detail, setDetail] = useState<Detail>()
  const [reminded, setReminded] = useState<Set<string>>(() => new Set())
  const remind = (id: string) => {
    void remindRequestById(id, tokenService?.tokenAddress?.toString())
      .then((ok) => ok && setReminded((previous) => new Set(previous).add(id)))
      .catch(console.warn)
  }
  const request = requests.find((r) => r.id === detail?.id)
  useEffect(() => {
    if (detail && !request) setDetail(undefined)
  }, [detail, request])
  const close = () => setDetail(undefined)
  const groups = [
    { title: "Contacts", requests: contactRequests },
    { title: "Links", requests: linkRequests },
  ]
  const overlay =
    request &&
    detail &&
    (request.kind === "link" ? (
      detail.action === "remove" ? (
        <CancelRequestLinkModal requestId={request.id} onClose={close} />
      ) : (
        <SharePaylinkModal
          request={request}
          requesterTag={loadWalletIdentity()?.handle ?? ""}
          onCancel={() => setDetail({ id: request.id, action: "remove" })}
          onClose={close}
        />
      )
    ) : (
      <RequestDetailModal
        requestId={request.id}
        tag={request.contactTag}
        initialStep={detail.action === "cancel" ? "confirm" : "detail"}
        reminded={reminded.has(request.id)}
        onRemind={() => remind(request.id)}
        onClose={close}
      />
    ))

  return (
    <RequestsPanel title="Outgoing requests" overlays={overlay}>
      {unavailable ? (
        <RequestsUnavailableNotice direction="outgoing" />
      ) : !hydrated ? (
        <RequestStatus loading>Loading outgoing requests…</RequestStatus>
      ) : requests.length === 0 ? (
        <RequestStatus>{REQUEST_EMPTY_COPY.outgoing}</RequestStatus>
      ) : (
        groups.map((group) => (
          <RequestGroup key={group.title} title={group.title} count={group.requests.length}>
            {group.requests.map((request) => {
              const link = request.kind === "link"
              return (
                <RequestListRow
                  key={request.id}
                  avatar={
                    link
                      ? undefined
                      : { name: request.contactTag, colors: avatarColors(request.contactTag) }
                  }
                  avatarIcon={link ? "qr-code" : undefined}
                  title={
                    link
                      ? "Requested via link"
                      : directory.lookup(request.contactTag)?.name ||
                        requesterHandle(request.contactTag)
                  }
                  meta={requestMeta(request, Date.now())}
                  amount={requestAmountLabel(request.amount)}
                  onClick={() => setDetail({ id: request.id, action: "view" })}
                  actions={[
                    {
                      title: link ? "Remove" : "Cancel",
                      icon: link ? "trash" : "x-circle",
                      actionStyle: "danger",
                      onClick: () =>
                        setDetail({ id: request.id, action: link ? "remove" : "cancel" }),
                    },
                    ...(!link
                      ? [
                          {
                            title: reminded.has(request.id) ? "Reminder sent" : "Remind",
                            icon: "bell",
                            disabled: reminded.has(request.id),
                            onClick: () => remind(request.id),
                          },
                        ]
                      : []),
                  ]}
                />
              )
            })}
          </RequestGroup>
        ))
      )}
    </RequestsPanel>
  )
}
