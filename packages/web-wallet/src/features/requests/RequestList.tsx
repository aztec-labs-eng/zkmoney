import type { ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import {
  ActivityListRow,
  type ActivityListRowProps,
  GradientText,
  Icon,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { PanelScrollArea } from "../../ui/PanelScrollArea"
import { useBack } from "../../ui/hooks"
import { PAYMENTS_PATH } from "../payments/paths"

export const REQUEST_EMPTY_COPY = {
  all: "You have no active requests.",
  incoming: "No one has requested payments from you.",
  outgoing: "You have not requested any payments.",
} as const

export function RequestStatus({
  children,
  loading = false,
}: {
  children: ReactNode
  loading?: boolean
}) {
  return (
    <p className="ww-requests__empty zkm-type-caption" role={loading ? "status" : undefined}>
      {children}
    </p>
  )
}

export function RequestSummaryEntry({
  title,
  count,
  summary,
  icon,
  to,
  className,
}: {
  title: string
  count: number
  summary?: string
  icon: string
  to: string
  className?: string
}) {
  const navigate = useNavigate()
  return (
    <button
      type="button"
      className={["zkm-btn-reset ww-send-option ww-entry-option ww-request-summary", className]
        .filter(Boolean)
        .join(" ")}
      aria-label={`${title}, ${count} pending`}
      onClick={() => navigate(to)}
    >
      <span className="ww-send-option__body">
        <span className="ww-send-option__icon">
          <Icon name={icon} size={18} />
        </span>
        <span className="ww-send-option__text">
          <span className="zkm-type-card-title">{title}</span>
          {summary && <span className="zkm-type-caption">{summary}</span>}
        </span>
      </span>
      <span className="ww-request-count">{count}</span>
      <Icon
        className="ww-entry-option__chevron"
        name="chevron-right"
        size={16}
        color="var(--text-secondary)"
      />
    </button>
  )
}

export function RequestsPanel({
  title,
  children,
  overlays,
}: {
  title: string
  children: ReactNode
  overlays?: ReactNode
}) {
  const back = useBack(PAYMENTS_PATH)
  return (
    <div className="ww-panel ww-requests">
      <div className="ww-panel__head ww-requests__head">
        <span className="ww-requests__back">
          <TopNavIconButton icon="arrow-left" ariaLabel="Back" onClick={back} />
        </span>
        <GradientText className="zkm-type-page-title">{title}</GradientText>
      </div>
      <PanelScrollArea>{children}</PanelScrollArea>
      {overlays}
    </div>
  )
}

export function RequestGroup({
  title,
  count,
  children,
}: {
  title: string
  count: number
  children: ReactNode
}) {
  if (count === 0) return null
  return (
    <section className="ww-contacts__section" aria-label={title}>
      <div className="ww-contacts__section-head">
        <span className="ww-contacts__label zkm-type-caption-med">{title}</span>
        <span className="ww-request-count">{count}</span>
      </div>
      <div className="ww-activity__group">{children}</div>
    </section>
  )
}

export function RequestListRow({
  avatar,
  avatarIcon,
  title,
  meta,
  amount,
  actions,
  onClick,
}: Pick<ActivityListRowProps, "avatar" | "avatarIcon" | "amount" | "actions" | "onClick"> & {
  title: string
  meta: string
}) {
  return (
    <ActivityListRow
      variant="split"
      className="ww-request-row"
      avatar={avatar}
      avatarIcon={avatarIcon}
      counterparty={title}
      timestamp={meta}
      amount={amount}
      actions={actions}
      onClick={onClick}
    />
  )
}
