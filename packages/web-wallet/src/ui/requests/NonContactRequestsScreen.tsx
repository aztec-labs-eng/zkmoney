import { useState, type ComponentType, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { useActionState } from "@obsidion/wallet-features/flows/useActionGate"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { useScreenFlow } from "../parts/useScreenFlow"
import { requestMoney, WalletError, type PaymentRequest } from "@obsidion/front-core"
import {
  AvatarStack,
  CountBadge,
  EmptyState,
  GradientInitialAvatar,
  Icon,
  InfoBox,
  MenuList,
  MenuListRow,
  PillButton,
  SecondaryPage,
} from "@obsidion/web-ds"
import { fmt } from "../../lib/fmt"
import copy from "@obsidion/wallet-features/requests/NonContactRequestsScreen/NonContactRequestsScreen.copy"
import { useBack } from "../parts/hooks"
import { useCompactLayout } from "../parts/usePhoneLayout"
import { relativeTimeLabel, requestAmountLabel } from "../parts/format"
import { declineRequestById } from "@obsidion/wallet-features/flows/contacts/requestActions"
import { useStore } from "@obsidion/front-core/react"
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
import { requestPostState } from "@obsidion/wallet-features/flows/requests/requestPosts"
import { useNonContactRequests } from "@obsidion/wallet-features/flows/requests/useNonContactRequests"
import styles from "./NonContactRequestsScreen.module.css"

/** The non-contact inbox over the account's contact book. */
export function useNonContactInbox() {
  return useNonContactRequests(useSession(), useContactDirectory())
}

/** Link into the non-contact requests inbox; nothing while it is empty or turned off. */
export function NonContactRequestsEntry({
  className,
  title = copy.entryTitle,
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
      className={["zkm-btn-reset zkm-pressable zkm-hover", styles.entry, className]
        .filter(Boolean)
        .join(" ")}
      onClick={() => navigate(NON_CONTACT_REQUESTS_PATH)}
    >
      <AvatarStack names={tags} tone="other" />
      <span className={styles.text}>
        <span className={styles.title}>{title}</span>
        <span className={styles.summary}>{requestersSummary(requests)}</span>
      </span>
      <CountBadge
        count={requests.length}
        label={fmt(copy.requestCount, { count: requests.length })}
      />
      <Icon name="chevron-right" size={14} color="var(--text-primary)" />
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
        leading={<AvatarStack names={requests.map((r) => r.contactTag)} tone="other" />}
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
export function NonContactRequestsScreen({
  Payer,
}: {
  /** A request's sheet, then its payment: the app hands in the Pay sheet's payer. */
  Payer: ComponentType<{
    requestId: string
    intro: (pay: () => void) => ReactNode
    onClose: () => void
  }>
}) {
  const navigate = useNavigate()
  const session = useSession()
  const guard = useScreenFlow(
    {
      state: useActionState(session, session.page.demo.active()),
      page: session.page,
      openMigrationDialog,
    },
    openActionGuard,
  ).press
  const back = useBack("/contacts")
  const { requests, allowed, unavailable } = useNonContactInbox()
  const [detailId, setDetailId] = useState<string | null>(null)
  // Closes when the request leaves the list: expired, answered, declined, or no longer checkable.
  const detail = requests.find((r) => r.id === detailId)
  const [decliningAll, setDecliningAll] = useState(false)
  const now = useStore(session.page.wallClock)
  // A narrow row gives the whole tag the room the badge would take.
  const compact = useCompactLayout()

  const declineFailed = (cause: unknown, context: string) =>
    session.page.platform.errors.report(
      new WalletError("request.undeclined", undefined, { cause }),
      context,
    )
  const { records: operations } = useStore(session.operations.view)
  // A decline on its way out keeps the request listed until it is sent.
  const declining = (request: PaymentRequest) =>
    requestPostState(request, operations) === "declining"
  const decline = (request: PaymentRequest) => {
    if (declining(request)) return
    void declineRequestById(session, request.id).catch((cause: unknown) =>
      declineFailed(cause, "requests:decline"),
    )
  }
  // Every request is tried; one sheet reports the first failure.
  const declineAll = async () => {
    setDecliningAll(true)
    const failures: unknown[] = []
    try {
      for (const request of requests.filter((r) => !declining(r)))
        await declineRequestById(session, request.id).catch((cause: unknown) =>
          failures.push(cause),
        )
    } finally {
      setDecliningAll(false)
    }
    if (failures.length > 0) declineFailed(failures[0], "requests:decline-all")
  }
  // Pay slides straight to the passkey, and paying saves the requester. A sheet whose payment
  // started stays up after the request leaves the list.
  const [payStarted, setPayStarted] = useState(false)
  const closeDetail = () => {
    setDetailId(null)
    setPayStarted(false)
  }
  return (
    <SecondaryPage
      title={copy.title}
      back={{ label: copy.back, onClick: back }}
      width="wide"
      testId="non-contact-requests"
      trailing={
        requests.length > 0 ? (
          <PillButton
            label={copy.declineAll}
            size="md"
            disabled={decliningAll || requests.every(declining)}
            onClick={() => void declineAll()}
          />
        ) : undefined
      }
    >
      <InfoBox>{copy.explainer}</InfoBox>
      {unavailable ? (
        <RequestsUnavailableNotice />
      ) : requests.length > 0 ? (
        <MenuList ariaLabel={copy.title}>
          {requests.map((request) => (
            <MenuListRow
              key={request.id}
              leading={<GradientInitialAvatar name={request.contactTag} size={40} tone="other" />}
              title={requesterHandle(request.contactTag)}
              titleBadge={compact ? undefined : copy.notContact}
              subtitle={requestMeta(request, relativeTimeLabel(request.createdAt, now))}
              value={requestAmountLabel(requestMoney(request))}
              stack
              control={
                <>
                  <PillButton
                    label={copy.decline}
                    size="md"
                    disabled={declining(request)}
                    onClick={() => decline(request)}
                  />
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
      {detailId && (detail || payStarted) && (
        <Payer
          key={detailId}
          requestId={detailId}
          onClose={closeDetail}
          intro={(pay) =>
            detail ? (
              <IncomingRequestDetailModal
                request={detail}
                now={now}
                fromNonContact
                onClose={closeDetail}
                onDecline={() => {
                  decline(detail)
                  closeDetail()
                }}
                onSend={() =>
                  guard("send", () => {
                    setPayStarted(true)
                    pay()
                  })
                }
              />
            ) : null
          }
        />
      )}
    </SecondaryPage>
  )
}
