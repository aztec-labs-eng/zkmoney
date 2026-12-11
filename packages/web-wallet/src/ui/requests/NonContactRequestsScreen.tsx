import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { useActionState } from "@obsidion/wallet-features/flows/useActionGate"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { useScreenFlow } from "../parts/useScreenFlow"
import { requestMoney, WalletError, type PaymentRequest } from "@obsidion/front-core"
import {
  GlassCircleButton,
  GradientInitialAvatar,
  GradientText,
  Icon,
  avatarColors,
} from "@obsidion/web-ds"
import { useBack } from "../parts/hooks"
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
import { savedRequestAmountDisplay } from "@obsidion/wallet-features/flows/requests/requestLink"
import copy from "@obsidion/wallet-features/requests/NonContactRequestsScreen/NonContactRequestsScreen.copy"

/** The non-contact inbox over the account's contact book. */
export function useNonContactInbox() {
  return useNonContactRequests(useSession(), useContactDirectory())
}

/** Link into the non-contact requests inbox; nothing while it is empty or turned off. */
export function NonContactRequestsEntry({
  className,
  title = copy.title,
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
      className={["zkm-btn-reset zkm-pressable ww-noncontacts-entry", className]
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
      <span className="ww-noncontacts-entry__count">{requests.length}</span>
      <Icon name="arrow-right-s-line" size={14} color="var(--text-primary)" />
    </button>
  )
}

function RequestRow({
  request,
  now,
  onDecline,
  onView,
}: {
  request: PaymentRequest
  now: number
  onDecline: () => void
  onView: () => void
}) {
  return (
    <div className="ww-noncontacts__row">
      <GradientInitialAvatar
        name={request.contactTag}
        colors={avatarColors(request.contactTag)}
        size={40}
      />
      <span className="ww-noncontacts__who">
        <span className="ww-noncontacts__name">
          <span className="ww-noncontacts__tag">{requesterHandle(request.contactTag)}</span>
          <span className="ww-noncontacts__pill">{copy.notInContacts}</span>
        </span>
        <span className="ww-noncontacts__meta">
          {requestMeta(request, relativeTimeLabel(request.createdAt, now))}
        </span>
      </span>
      <span className="ww-noncontacts__amount">{requestAmountLabel(requestMoney(request))}</span>
      <span className="ww-noncontacts__actions">
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-noncontacts__action"
          onClick={onDecline}
        >
          {copy.decline}
        </button>
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-noncontacts__action ww-noncontacts__action--primary"
          onClick={onView}
        >
          {copy.view}
        </button>
      </span>
    </div>
  )
}

/**
 * The separate inbox for payment requests from people outside the contact book. They never reach
 * Activity, Home or notifications; paying one saves the requester as a contact.
 */
export function NonContactRequestsScreen() {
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

  const declineFailed = (cause: unknown, context: string) =>
    session.page.platform.errors.report(
      new WalletError("request.undeclined", undefined, { cause }),
      context,
    )
  const decline = (id: string) =>
    void declineRequestById(session, id).catch((cause: unknown) =>
      declineFailed(cause, "requests:decline"),
    )
  // Every request is tried; one sheet reports the first failure.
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
  // Same route as the Activity feed's Send-on-request; ContactPayScreen saves the unsaved requester.
  const pay = (request: PaymentRequest) =>
    guard("send", () =>
      navigate(`/contacts/${encodeURIComponent(request.contactTag)}/send`, {
        state: {
          request: {
            id: request.id,
            tag: request.contactTag,
            amount: savedRequestAmountDisplay(request),
            note: request.note,
          },
        },
      }),
    )

  return (
    <div className="ww-panel ww-noncontacts">
      <div className="ww-noncontacts__head">
        <GlassCircleButton ariaLabel={copy.back} onClick={back}>
          <Icon
            name="chevron-right"
            size={16}
            color="var(--text-secondary)"
            style={{ transform: "rotate(180deg)" }}
          />
        </GlassCircleButton>
        <GradientText size={18} weight={600} className="ww-noncontacts__title">
          {copy.title}
        </GradientText>
        {requests.length > 0 && (
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-noncontacts__decline-all"
            disabled={decliningAll}
            onClick={() => void declineAll()}
          >
            {copy.declineAll}
          </button>
        )}
      </div>
      <div className="ww-panel__scroll">
        <p className="ww-noncontacts__explainer">
          <Icon name="information-line" size={16} />
          {copy.explainer}
        </p>
        {unavailable ? (
          <RequestsUnavailableNotice />
        ) : requests.length > 0 ? (
          <div className="ww-contacts__group">
            {requests.map((request) => (
              <RequestRow
                key={request.id}
                request={request}
                now={now}
                onDecline={() => decline(request.id)}
                onView={() => setDetailId(request.id)}
              />
            ))}
          </div>
        ) : (
          <p className="ww-noncontacts__empty">{allowed ? copy.empty : copy.turnedOff}</p>
        )}
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-noncontacts__settings"
          onClick={() => navigate("/settings")}
        >
          {allowed ? copy.turnOff : copy.turnOn}
          <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
        </button>
      </div>
      {detail && (
        <IncomingRequestDetailModal
          request={detail}
          now={now}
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
