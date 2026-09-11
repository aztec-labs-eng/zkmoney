import { useCallback, useEffect, useRef, useState, type ComponentType } from "react"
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
import { Empty, EnvironmentBadge, Failure, Loading, utc, valueOrUnknown } from "./States"

const renderers: Record<string, ComponentType<{ record: CloudConsoleDetail }>> = {
  "error-report": ErrorReportPayload,
}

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
  useEffect(() => {
    heading.current?.focus()
  }, [id])
  const Renderer = renderers[source.kind] ?? GenericPayload
  return (
    <aside
      className="detail"
      aria-labelledby="detail-title"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault()
          close()
        }
      }}
    >
      <header className="detail-header">
        <div>
          <p className="eyebrow">Report details</p>
          <h2 id="detail-title" ref={heading} tabIndex={-1}>
            Submission #{id}
          </h2>
          <EnvironmentBadge label={environmentLabel} />
          <p className="muted">{source.label}</p>
        </div>
        <button aria-label="Close report details" className="close-detail" onClick={close}>
          ×
        </button>
      </header>
      {!source.capabilities.get ? (
        <Empty title="Details are not supported">This source provides summary records only.</Empty>
      ) : result.status === "loading" ? (
        <Loading label={`Loading ${environmentLabel} report…`} />
      ) : result.status === "error" ? (
        <Failure error={result.error} retry={() => setRevision((n) => n + 1)} />
      ) : (
        <>
          <section className="detail-section">
            <h3>Title</h3>
            <pre>{result.data.title}</pre>
            <h3>Message</h3>
            <pre>{result.data.message}</pre>
          </section>
          <section className="detail-section">
            <h3>Submission</h3>
            <dl>
              <dt>Environment</dt>
              <dd>{environmentLabel}</dd>
              <dt>Source</dt>
              <dd>{source.label}</dd>
              <dt>Report ID</dt>
              <dd>{result.data.id}</dd>
              <dt>Stored at</dt>
              <dd>{utc(result.data.timestamp)}</dd>
              <dt>Platform</dt>
              <dd>{valueOrUnknown(result.data.platform)}</dd>
              <dt>App version</dt>
              <dd>{valueOrUnknown(result.data.appVersion)}</dd>
              <dt>Context</dt>
              <dd>{valueOrUnknown(result.data.context)}</dd>
            </dl>
          </section>
          <Renderer record={result.data} />
        </>
      )}
    </aside>
  )
}

function ErrorReportPayload({ record }: { record: CloudConsoleDetail }) {
  if (
    record.kind !== "error-report" ||
    !(record.detail === null || typeof record.detail === "string") ||
    typeof record.metadata !== "object" ||
    !record.metadata
  )
    return <GenericPayload record={record} />
  const detail = record as unknown as CloudConsoleErrorReportDetail
  return (
    <>
      <section className="detail-section">
        <h3>Diagnostics / stack</h3>
        <pre>{detail.detail ?? "No diagnostics provided."}</pre>
      </section>
      <details className="detail-section">
        <summary>Report metadata</summary>
        <p className="muted">
          Report-stream identifiers describe the submission context. They are not unique submission
          IDs.
        </p>
        <dl>
          <dt>Report environment</dt>
          <dd>{detail.metadata.reportEnvironment}</dd>
          <dt>Session ID</dt>
          <dd>{valueOrUnknown(detail.metadata.sessionId)}</dd>
          <dt>User agent</dt>
          <dd>{valueOrUnknown(detail.metadata.userAgent)}</dd>
        </dl>
      </details>
    </>
  )
}

function GenericPayload({ record }: { record: CloudConsoleDetail }) {
  return (
    <details className="detail-section">
      <summary>Source payload</summary>
      <pre>{JSON.stringify(record, null, 2)}</pre>
    </details>
  )
}
