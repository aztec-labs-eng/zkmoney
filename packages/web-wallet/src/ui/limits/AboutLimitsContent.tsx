import { useId, useRef, useState, type ReactNode } from "react"
import { Icon, TextLink } from "@obsidion/web-ds"
import {
  aboutLimitsView,
  type AboutLimitsFacts,
  type AboutLimitsFormat,
  type LimitsRow,
  type LimitsSectionView,
  type LimitsTopic,
} from "@obsidion/wallet-features/limits/aboutLimitsView"
import { LIMITS_DOCS_URL } from "../../lib/links"
import { CheckAgainPill } from "../parts/CheckAgainPill/CheckAgainPill"
import * as copy from "@obsidion/wallet-features/limits/limitsCopy"
import { useDomEffect } from "../parts/useDomEffect"
import { useSession } from "../../session/session"
import "./aboutLimits.css"

export function LimitsRows({
  rows,
  recheck,
}: {
  rows: (LimitsRow & { testId?: string })[]
  recheck?: ReactNode
}) {
  return (
    <dl className="ww-about-limits__rows">
      {rows.map((row) => (
        <div key={row.label} className="ww-about-limits__row">
          <dt>{row.label}</dt>
          <dd data-testid={row.testId}>
            {row.value}
            {row.recheck && recheck}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function LimitsSection({
  testId,
  title,
  view,
  expanded,
  onToggle,
  detail,
  onRetry,
}: {
  testId: string
  title: string
  view: LimitsSectionView<string> & { canRetry?: boolean }
  expanded: boolean
  onToggle: () => void
  detail?: ReactNode
  onRetry?: () => void
}) {
  const { page } = useSession()
  const headingId = useId()
  const bodyId = useId()
  const statusRef = useRef<HTMLParagraphElement>(null)
  const retried = useRef(false)
  const rowRetry = !!onRetry && view.rows.some((row) => row.recheck)
  const showRetry = !!view.canRetry && !!onRetry && !rowRetry
  useDomEffect(() => {
    if (showRetry || !retried.current) return
    retried.current = false
    const status = statusRef.current
    const active = document.activeElement
    if (status && (!active || active.contains(status))) status.focus()
  }, [showRetry])
  return (
    <section
      aria-labelledby={headingId}
      data-testid={testId}
      data-state={view.state}
      data-expanded={expanded}
      className="ww-about-limits__section"
    >
      <h3 id={headingId} className="ww-about-limits__title">
        <button
          type="button"
          className="zkm-btn-reset ww-about-limits__toggle"
          aria-expanded={expanded}
          aria-controls={bodyId}
          data-testid={`${testId}-toggle`}
          onClick={onToggle}
        >
          {title}
          <Icon name={expanded ? "chevron-up" : "chevron-down"} size={16} />
        </button>
      </h3>
      {view.status && (
        <p
          role="status"
          ref={statusRef}
          tabIndex={-1}
          data-testid={`${testId}-state`}
          className="ww-about-limits__status"
        >
          <span aria-hidden="true" className="ww-about-limits__icon">
            <Icon name={view.status.icon} size={16} />
          </span>
          {view.status.text}
        </p>
      )}
      {showRetry && (
        <button
          type="button"
          className="zkm-btn-reset ww-about-limits__retry"
          data-testid={`${testId}-retry`}
          onClick={() => {
            retried.current = true
            onRetry!()
          }}
        >
          {copy.CHECK_AGAIN}
        </button>
      )}
      <div id={bodyId} className="ww-about-limits__body" hidden={!expanded}>
        {detail}
        {view.rows.length > 0 && (
          <LimitsRows
            rows={view.rows}
            recheck={
              rowRetry && (
                <CheckAgainPill
                  clock={page}
                  checking={view.state === "loading"}
                  onClick={onRetry!}
                  testId={`${testId}-retry`}
                />
              )
            }
          />
        )}
        {view.notes.map((note) => (
          <p key={note} className="ww-about-limits__note">
            {note}
          </p>
        ))}
      </div>
    </section>
  )
}

const ORDER: LimitsTopic[] = ["limit", "capacity", "sponsorship"]

export type LimitsDetails = Partial<Record<LimitsTopic, ReactNode>>

export function AboutLimitsContent({
  facts,
  topic,
  details,
  onRetryCapacity,
  onRetrySponsorship,
  format,
  showCapacity = true,
}: {
  facts: AboutLimitsFacts
  topic?: LimitsTopic
  details?: LimitsDetails
  onRetryCapacity?: () => void
  onRetrySponsorship?: () => void
  format?: AboutLimitsFormat
  showCapacity?: boolean
}) {
  const view = aboutLimitsView(facts, format)
  const [open, setOpen] = useState<ReadonlySet<LimitsTopic>>(() => new Set(topic ? [topic] : ORDER))
  const section = (key: LimitsTopic) => {
    const props = {
      expanded: open.has(key),
      onToggle: () =>
        setOpen((current) => {
          const next = new Set(current)
          if (!next.delete(key)) next.add(key)
          return next
        }),
      detail: details?.[key],
    }
    switch (key) {
      case "limit":
        return (
          <LimitsSection
            key={key}
            testId="about-limits-operation"
            title={copy.LIMIT_TITLE}
            view={view.operation}
            {...props}
          />
        )
      case "capacity":
        return (
          <LimitsSection
            key={key}
            testId="about-limits-capacity"
            title={copy.CAPACITY_TITLE}
            view={view.capacity}
            onRetry={onRetryCapacity}
            {...props}
          />
        )
      case "sponsorship":
        return (
          <LimitsSection
            key={key}
            testId="about-limits-sponsorship"
            title={copy.SPONSORSHIP_TITLE}
            view={view.sponsorship}
            onRetry={onRetrySponsorship}
            {...props}
          />
        )
    }
  }
  const shown = showCapacity ? ORDER : ORDER.filter((key) => key !== "capacity")
  const order = topic ? [topic, ...shown.filter((key) => key !== topic)] : shown
  return (
    <div className="ww-about-limits">
      {order.map(section)}
      <TextLink href={LIMITS_DOCS_URL} testId="about-limits-more" size={14}>
        {copy.MORE_INFO}
        <Icon name="link" size={14} />
      </TextLink>
    </div>
  )
}
