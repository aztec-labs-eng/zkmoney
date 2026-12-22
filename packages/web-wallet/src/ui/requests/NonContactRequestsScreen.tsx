import { useState, type ComponentType, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { useActionState } from "@obsidion/wallet-features/flows/useActionGate"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { useScreenFlow } from "../parts/useScreenFlow"
import { requestMoney, WalletError } from "@obsidion/front-core"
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
import { useNonContactRequests } from "@obsidion/wallet-features/flows/requests/useNonContactRequests"
import styles from "./NonContactRequestsScreen.module.css"

export function useNonContactInbox() {
  return useNonContactRequests(useSession(), useContactDirectory())
}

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

export function NonContactRequestsScreen({
  Payer,
}: {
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
  const detail = requests.find((r) => r.id === detailId)
  const [decliningAll, setDecliningAll] = useState(false)
  const now = useStore(session.page.wallClock)
  const compact = useCompactLayout()

  const declineFailed = (cause: unknown, context: string) =>
    session.page.platform.errors.report(
      new WalletError("request.undeclined", undefined, { cause }),
      context,
    )
  const decline = (id: string) =>
    void declineRequestById(session, id).catch((cause: unknown) =>
      declineFailed(cause, "requests:decline"),
    )
  const declineAll = async () => {
    setDecliningAll(true)
    const failures: unknown[] = []
    try {
      for (const request of requests)
        await declineRequestById(session, request.id).catch((cause: unknown) =>
          failures.push(cause),
        )
    } finally {
      setDecliningAll(false)
    }
    if (failures.length > 0) declineFailed(failures[0], "requests:decline-all")
  }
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
            disabled={decliningAll}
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
                  decline(detail.id)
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
