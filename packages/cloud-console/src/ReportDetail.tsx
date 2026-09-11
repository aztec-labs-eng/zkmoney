import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from "react"
import type {
  CloudConsoleErrorReportDetail,
  CloudConsoleSourceDescriptor,
} from "@obsidion/core/types"
import {
  CloudConsoleClient,
  cloudConsoleQueryKey,
  useCloudConsoleResource,
  type CloudConsoleDetail,
  type CloudConsoleScope,
} from "@obsidion/front-core/cloud-console"
import { usePreviousReady } from "./Motion"
import { contextTone, Icon } from "./Visuals"
import { Empty, EnvironmentBadge, Failure, Loading, utc, valueOrUnknown } from "./States"

export function ReportDetail({
  client,
  scope,
  environmentLabel,
  source,
  id,
  refreshRevision,
  close,
}: {
  client: CloudConsoleClient
  scope: CloudConsoleScope
  environmentLabel: string
  source: CloudConsoleSourceDescriptor
  id: string
  refreshRevision: number
  close: () => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  const [revision, setRevision] = useState(0)
  const [copyStatus, setCopyStatus] = useState("")
  const [active, setActive] = useState("Message")
  const load = useCallback(
    (signal: AbortSignal) => client.detail(scope, id, signal),
    [client, scope, id],
  )
  const result = useCloudConsoleResource(
    source.capabilities.get
      ? cloudConsoleQueryKey(scope, `detail:${refreshRevision}:${revision}`, id)
      : null,
    load,
  )
  const data = usePreviousReady(result)
  useEffect(() => {
    if (!copyStatus) return
    const timer = setTimeout(() => setCopyStatus(""), 2400)
    return () => clearTimeout(timer)
  }, [copyStatus])
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [id])
  return (
    <aside
      className="detail"
      aria-label={`Submission #${id}`}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault()
          close()
        }
      }}
    >
      <button className="mobile-back text-button" onClick={close}>
        ← Back to reports
      </button>
      <header className="detail-header">
        <h2 ref={heading} tabIndex={-1}>
          Submission #{id}
        </h2>
        <EnvironmentBadge label={environmentLabel} environment={scope.environment} />
        <button aria-label="Close report details" className="close-detail" onClick={close}>
          ×
        </button>
      </header>
      {!source.capabilities.get ? (
        <Empty title="Details are not supported">This source provides summary records only.</Empty>
      ) : result.status === "error" ? (
        <Failure error={result.error} retry={() => setRevision((n) => n + 1)} />
      ) : !data ? (
        <Loading label={`Loading ${environmentLabel} report…`} />
      ) : (
        <>
          {result.status === "loading" && (
            <p className="detail-refresh-status" role="status">
              Refreshing report… Showing the previous submission.
            </p>
          )}
          <div className="detail-intro" data-context-tone={contextTone(data.context)}>
            <p className="detail-context context-label">{valueOrUnknown(data.context)}</p>
            <h3 className="detail-report-title">{data.title || "Untitled report"}</h3>
            <div className="detail-tags">
              <span className="platform-tag">{valueOrUnknown(data.platform)}</span>
              <span title={valueOrUnknown(data.appVersion)}>{valueOrUnknown(data.appVersion)}</span>
            </div>
            <p className="muted stored-time">
              <time dateTime={data.timestamp}>{utc(data.timestamp)}</time>
            </p>
          </div>
          <DetailContent
            record={data}
            environmentLabel={environmentLabel}
            source={source}
            active={active}
            setActive={setActive}
          />
          <footer className="detail-footer">
            <button
              className="copy-report"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(id)
                  setCopyStatus("Report ID copied.")
                } catch {
                  setCopyStatus("Could not copy. Select the report ID in Metadata to copy it.")
                }
              }}
            >
              <Icon name="copy" /> Copy report ID
            </button>
            <span className="copy-status" role="status">
              {copyStatus}
            </span>
            <span className="muted">Original submission · Read only</span>
          </footer>
        </>
      )}
    </aside>
  )
}

function DetailContent({
  record,
  environmentLabel,
  source,
  active,
  setActive,
}: {
  record: CloudConsoleDetail
  environmentLabel: string
  source: CloudConsoleSourceDescriptor
  active: string
  setActive: (tab: string) => void
}) {
  const prefix = useId()
  const isError =
    source.kind === "error-report" &&
    record.kind === "error-report" &&
    (record.detail === null || typeof record.detail === "string") &&
    typeof record.metadata === "object" &&
    record.metadata !== null
  const detail = isError ? (record as unknown as CloudConsoleErrorReportDetail) : undefined
  const tabs = detail ? ["Message", "Diagnostics", "Metadata"] : ["Message", "Metadata", "Payload"]
  return (
    <>
      <div
        className="detail-tabs"
        role="tablist"
        aria-label="Report content"
        style={{ "--active-tab": tabs.indexOf(active) } as CSSProperties}
      >
        <span className="tab-indicator" aria-hidden="true" />
        {tabs.map((tab, index) => (
          <button
            key={tab}
            id={`${prefix}-${tab}`}
            role="tab"
            type="button"
            aria-selected={active === tab}
            aria-controls={`${prefix}-${tab}-panel`}
            tabIndex={active === tab ? 0 : -1}
            onClick={() => setActive(tab)}
            onKeyDown={(event) => {
              const next =
                event.key === "ArrowRight"
                  ? (index + 1) % tabs.length
                  : event.key === "ArrowLeft"
                  ? (index + tabs.length - 1) % tabs.length
                  : event.key === "Home"
                  ? 0
                  : event.key === "End"
                  ? tabs.length - 1
                  : undefined
              if (next !== undefined) {
                event.preventDefault()
                setActive(tabs[next])
                document.getElementById(`${prefix}-${tabs[next]}`)?.focus()
              }
            }}
          >
            {tab}
          </button>
        ))}
      </div>
      {tabs.map((tab) => (
        <section
          key={tab}
          id={`${prefix}-${tab}-panel`}
          role="tabpanel"
          aria-labelledby={`${prefix}-${tab}`}
          hidden={active !== tab}
          tabIndex={0}
          className="detail-section"
        >
          {tab === "Message" ? (
            <>
              <p className="eyebrow">Original message</p>
              <pre>{record.message}</pre>
              <p className="field-hint">Report content is displayed as plain text.</p>
            </>
          ) : tab === "Diagnostics" ? (
            <>
              <p className="eyebrow">Diagnostics / stack</p>
              <pre className="diagnostics">{detail?.detail ?? "No diagnostics provided."}</pre>
            </>
          ) : tab === "Metadata" ? (
            <>
              <dl>
                <dt>Environment</dt>
                <dd>{environmentLabel}</dd>
                <dt>Source</dt>
                <dd>{source.label}</dd>
                <dt>Report ID</dt>
                <dd>{record.id}</dd>
                <dt>Stored at</dt>
                <dd>{utc(record.timestamp)}</dd>
                <dt>Platform</dt>
                <dd>{valueOrUnknown(record.platform)}</dd>
                <dt>App version</dt>
                <dd>{valueOrUnknown(record.appVersion)}</dd>
                <dt>Context</dt>
                <dd>{valueOrUnknown(record.context)}</dd>
                {detail && (
                  <>
                    <dt>Report environment</dt>
                    <dd>{detail.metadata.reportEnvironment}</dd>
                    <dt>Session ID</dt>
                    <dd>{valueOrUnknown(detail.metadata.sessionId)}</dd>
                    <dt>User agent</dt>
                    <dd>{valueOrUnknown(detail.metadata.userAgent)}</dd>
                  </>
                )}
              </dl>
              {detail && (
                <p className="field-hint">
                  Report-stream identifiers describe the submission context. They are not unique
                  submission IDs.
                </p>
              )}
            </>
          ) : (
            <details open>
              <summary>Source payload</summary>
              <pre>{JSON.stringify(record, null, 2)}</pre>
            </details>
          )}
        </section>
      ))}
    </>
  )
}
