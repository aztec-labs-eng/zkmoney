import { useEffect, useId, useRef, type ReactNode, type Ref } from "react"
import { Icon } from "@obsidion/web-ds"
import {
  aboutLimitsView,
  type AboutLimitsFacts,
  type AboutLimitsFormat,
  type LimitsSectionView,
} from "./aboutLimitsView"

function LimitsSection({
  testId,
  title,
  view,
  statusRef,
  children,
}: {
  testId: string
  title: string
  view: LimitsSectionView<string>
  /** Makes the status focusable, so focus can move to it when a button in the section is removed. */
  statusRef?: Ref<HTMLParagraphElement>
  children?: ReactNode
}) {
  const headingId = useId()
  return (
    <section
      aria-labelledby={headingId}
      data-testid={testId}
      data-state={view.state}
      className="ww-fund__fields"
    >
      <h3 id={headingId} className="ww-fund__label">
        {title}
      </h3>
      {view.status && (
        <p
          role="status"
          ref={statusRef}
          tabIndex={statusRef ? -1 : undefined}
          data-testid={`${testId}-state`}
          className="ww-deposit__note"
          style={{ display: "inline-flex", alignItems: "center", gap: 8, textAlign: "left" }}
        >
          <span aria-hidden="true" style={{ display: "inline-flex" }}>
            <Icon name={view.status.icon} size={16} />
          </span>
          {view.status.text}
        </p>
      )}
      {view.rows.length > 0 && (
        <div className="ww-deposit__facts">
          {view.rows.map((row) => (
            <div key={row.label} className="ww-deposit__fact">
              <span>{row.label}</span>
              <b>{row.value}</b>
            </div>
          ))}
        </div>
      )}
      {view.notes.map((note) => (
        <p key={note} className="ww-deposit__note" style={{ textAlign: "left" }}>
          {note}
        </p>
      ))}
      {children}
    </section>
  )
}

/** Body of the About limits sheet. Facts come from their owners; this only presents them. */
export function AboutLimitsContent({
  facts,
  onRetryCapacity,
  format,
}: {
  facts: AboutLimitsFacts
  onRetryCapacity?: () => void
  format?: AboutLimitsFormat
}) {
  const view = aboutLimitsView(facts, format)
  const { canRetry } = view.capacity
  const capacityStatus = useRef<HTMLParagraphElement>(null)
  const retried = useRef(false)
  // A successful retry removes the focused button. Keep keyboard focus in the section, unless the
  // user already moved it elsewhere.
  useEffect(() => {
    if (canRetry || !retried.current) return
    retried.current = false
    const status = capacityStatus.current
    const active = document.activeElement
    if (status && (!active || active.contains(status))) status.focus()
  }, [canRetry])
  return (
    <>
      <LimitsSection
        testId="about-limits-operation"
        title="Maximum per transaction"
        view={view.operation}
      />
      <LimitsSection
        testId="about-limits-capacity"
        title="Shared deposit capacity"
        view={view.capacity}
        statusRef={capacityStatus}
      >
        {canRetry && onRetryCapacity && (
          <button
            type="button"
            className="zkm-btn-reset ww-deposit__link"
            data-testid="about-limits-capacity-retry"
            onClick={() => {
              retried.current = true
              onRetryCapacity()
            }}
          >
            Check again
          </button>
        )}
      </LimitsSection>
      <LimitsSection
        testId="about-limits-sponsorship"
        title="Sponsored transactions"
        view={view.sponsorship}
      />
    </>
  )
}
