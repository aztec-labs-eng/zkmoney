import { useEffect, useId, useRef } from "react"
import { Icon } from "@obsidion/web-ds"
import {
  aboutLimitsView,
  type AboutLimitsFacts,
  type AboutLimitsFormat,
  type LimitsSectionView,
} from "./aboutLimitsView"
import "./aboutLimits.css"

function LimitsSection({
  testId,
  title,
  view,
  onRetry,
}: {
  testId: string
  title: string
  view: LimitsSectionView<string> & { canRetry?: boolean }
  onRetry?: () => void
}) {
  const headingId = useId()
  const statusRef = useRef<HTMLParagraphElement>(null)
  const retried = useRef(false)
  const showRetry = !!view.canRetry && !!onRetry
  // A successful retry removes the focused button. Keep keyboard focus in the section, unless the
  // user already moved it elsewhere.
  useEffect(() => {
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
      className="ww-about-limits__section"
    >
      <h3 id={headingId} className="ww-about-limits__title">
        {title}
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
      {view.rows.length > 0 && (
        <dl className="ww-about-limits__rows">
          {view.rows.map((row) => (
            <div key={row.label} className="ww-about-limits__row">
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {view.notes.map((note) => (
        <p key={note} className="ww-about-limits__note">
          {note}
        </p>
      ))}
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
          Check again
        </button>
      )}
    </section>
  )
}

/** Body of the About limits sheet. Facts come from their owners; this only presents them. */
export function AboutLimitsContent({
  facts,
  onRetryCapacity,
  onRetrySponsorship,
  format,
}: {
  facts: AboutLimitsFacts
  onRetryCapacity?: () => void
  onRetrySponsorship?: () => void
  format?: AboutLimitsFormat
}) {
  const view = aboutLimitsView(facts, format)
  return (
    <div className="ww-about-limits">
      <LimitsSection
        testId="about-limits-operation"
        title="Maximum per transaction"
        view={view.operation}
      />
      <LimitsSection
        testId="about-limits-capacity"
        title="Shared deposit capacity"
        view={view.capacity}
        onRetry={onRetryCapacity}
      />
      <LimitsSection
        testId="about-limits-sponsorship"
        title="Sponsored transactions"
        view={view.sponsorship}
        onRetry={onRetrySponsorship}
      />
    </div>
  )
}
