import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { useActionGuard } from "@obsidion/wallet-features/flows/useActionGate"
import type { PaymentRequest } from "@obsidion/front-core"
import {
  avatarColors,
  AvatarStack,
  CountBadge,
  EmptyState,
  GradientInitialAvatar,
  Icon,
  InfoBox,
  MenuList,
  MenuListRow,
  PageHeader,
  PillButton,
} from "@obsidion/web-ds"
import { fmt } from "../../lib/fmt"
import copy from "./NonContactRequestsScreen.copy"
import { useBack } from "../../ui/hooks"
import { relativeTimeLabel, requestAmountLabel } from "../../ui/format"
import { declineRequestById } from "@obsidion/wallet-features/flows/contacts/requestActions"
import { useSession } from "../../session/session"
import { useContactDirectory } from "../../session/contacts"
import { IncomingRequestDetailModal } from "./IncomingRequestDetailModal"
import { RequestsUnavailableNotice } from "./RequestsUnavailableNotice/RequestsUnavailableNotice"
import {
  NON_CONTACT_REQUESTS_PATH,
  requestMeta,
  requesterHandle,
  requestersSummary,
} from "@obsidion/wallet-features/requests/nonContactView"
import { useNonContactRequests } from "@obsidion/wallet-features/flows/requests/useNonContactRequests"
import styles from "./NonContactRequestsScreen.module.css"

/** The non-contact inbox over the account's contact book. */
export function useNonContactInbox() {
  return useNonContactRequests(useSession(), useContactDirectory())
}

/** Link into the non-contact requests inbox; nothing while it is empty or turned off. */
export function NonContactRequestsEntry({
  className,
  title = "Requests",
}: {
  className?: string
  title?: string
}) {
  const navigate = useNavigate()
  const { requests } = useNonContactInbox()
  if (requests.length === 0) return null
  const tags = [...new Set(requests.map((r) => r.contactTag))]
  return (
    <button
      type="button"
      className={["zkm-btn-reset zkm-pressable zkm-hover ww-noncontacts-entry", className]
        .filter(Boolean)
        .join(" ")}
      onClick={() => navigate(NON_CONTACT_REQUESTS_PATH)}
    >
      <span className="ww-noncontacts-entry__avatars" aria-hidden>
        {tags.slice(0, 3).map((tag) => (
          <GradientInitialAvatar key={tag} name={tag} colors={avatarColors(tag)} size={40} />
        ))}
      </span>
      <span className="ww-noncontacts-entry__text">
        <span className="ww-noncontacts-entry__title">{title}</span>
        <span className="ww-noncontacts-entry__summary">{requestersSummary(requests)}</span>
      </span>
      <CountBadge
        count={requests.length}
        label={fmt(copy.requestCount, { count: requests.length })}
      />
      <Icon name="arrow-right-s-line" size={14} color="var(--text-primary)" />
    </button>
  )
}

/** The Contacts card for the same inbox: who asked, how many requests wait, and the way in. */
export function NonContactRequestsCard() {
  const navigate = useNavigate()
  const { requests } = useNonContactInbox()
  if (requests.length === 0) return null
  return (
    <MenuList ariaLabel={copy.cardTitle}>
      <MenuListRow
        leading={<AvatarStack names={requests.map((r) => r.contactTag)} />}
        title={copy.cardTitle}
        subtitle={requestersSummary(requests)}
        value={
          <CountBadge
            count={requests.length}
            label={fmt(copy.requestCount, { count: requests.length })}
          />
        }
        wrap
        onClick={() => navigate(NON_CONTACT_REQUESTS_PATH)}
      />
    </MenuList>
  )
}

/** The count of requests from people not in the contacts, for the Contacts item in the side rail. */
export function NonContactRequestsBadge() {
  const { requests } = useNonContactInbox()
  if (requests.length === 0) return null
  return (
    <CountBadge
      count={requests.length}
      label={fmt(copy.requestCount, { count: requests.length })}
    />
  )
}

/**
 * The separate inbox for payment requests from people outside the contact book. They never reach
 * Activity, Home or notifications; paying one saves the requester as a contact.
 */
export function NonContactRequestsScreen() {
  const navigate = useNavigate()
  const session = useSession()
  const guard = useActionGuard(session, session.page.demo.active())
  const back = useBack("/contacts")
  const { requests, allowed, unavailable } = useNonContactInbox()
  const [detailId, setDetailId] = useState<string | null>(null)
  // Closes when the request leaves the list: expired, answered, declined, or no longer checkable.
  const detail = requests.find((r) => r.id === detailId)
  const [decliningAll, setDecliningAll] = useState(false)
  const now = Date.now()

  const decline = (id: string) => void declineRequestById(session, id).catch(console.warn)
  const declineAll = async () => {
    setDecliningAll(true)
    try {
      for (const request of requests)
        await declineRequestById(session, request.id).catch(console.warn)
    } finally {
      setDecliningAll(false)
    }
  }
  // Same route as the Activity feed's Send-on-request; ContactPayScreen saves the unsaved requester.
  const pay = (request: PaymentRequest) =>
    guard("send", () =>
      navigate(`/contacts/${encodeURIComponent(request.contactTag)}/send`, {
        state: {
          request: {
            id: request.id,
            tag: request.contactTag,
            amount: request.amount,
            note: request.note,
          },
        },
      }),
    )

  return (
    <div className={styles.page} data-testid="non-contact-requests">
      <PageHeader
        title={copy.title}
        back={{ label: copy.back, onClick: back }}
        trailing={
          requests.length > 0 ? (
            <PillButton
              label={copy.declineAll}
              size="md"
              disabled={decliningAll}
              onClick={() => void declineAll()}
            />
          ) : undefined
        }
      />
      <InfoBox>{copy.explainer}</InfoBox>
      {unavailable ? (
        <RequestsUnavailableNotice />
      ) : requests.length > 0 ? (
        <MenuList ariaLabel={copy.title}>
          {requests.map((request) => (
            <MenuListRow
              key={request.id}
              leading={
                <GradientInitialAvatar
                  name={request.contactTag}
                  colors={avatarColors(request.contactTag)}
                  size={40}
                />
              }
              title={requesterHandle(request.contactTag)}
              titleBadge={copy.notContact}
              subtitle={requestMeta(request, relativeTimeLabel(request.createdAt, now))}
              value={requestAmountLabel(request.amount)}
              stack
              control={
                <>
                  <PillButton label={copy.decline} size="md" onClick={() => decline(request.id)} />
                  <PillButton
                    label={copy.view}
                    size="md"
                    tone="brand"
                    onClick={() => setDetailId(request.id)}
                  />
                </>
              }
            />
          ))}
        </MenuList>
      ) : (
        <EmptyState body={allowed ? copy.empty.allowed : copy.empty.off} />
      )}
      <MenuList ariaLabel={copy.settingsLabel}>
        <MenuListRow
          title={allowed ? copy.settings.off : copy.settings.on}
          wrap
          onClick={() => navigate("/settings")}
        />
      </MenuList>
      {detail && (
        <IncomingRequestDetailModal
          request={detail}
          fromNonContact
          onClose={() => setDetailId(null)}
          onDecline={() => {
            decline(detail.id)
            setDetailId(null)
          }}
          onSend={() => pay(detail)}
        />
      )}
    </div>
  )
}
