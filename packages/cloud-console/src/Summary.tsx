import { useCallback, useState } from "react"
import type { CloudConsoleQuery } from "@obsidion/core/types"
import {
  CloudConsoleClient,
  cloudConsoleQueryKey,
  useCloudConsoleResource,
  type CloudConsoleScope,
} from "@obsidion/front-core/cloud-console"
import { Card } from "@obsidion/web-ds"
import { Failure, Loading, valueOrUnknown } from "./States"

export function Summary({
  client,
  scope,
  query,
}: {
  client: CloudConsoleClient
  scope: CloudConsoleScope
  query: CloudConsoleQuery
}) {
  const [revision, setRevision] = useState(0)
  const load = useCallback(
    (signal: AbortSignal) => client.summary(scope, query, signal),
    [client, scope, query],
  )
  const summary = useCloudConsoleResource(
    cloudConsoleQueryKey(scope, `summary:${revision}`, query),
    load,
  )
  if (summary.status === "loading") return <Loading label="Loading submission summary…" />
  if (summary.status === "error")
    return <Failure error={summary.error} retry={() => setRevision((n) => n + 1)} />
  return (
    <div className="summary-grid">
      <Card padding={20} className="count-card">
        <h3>Matching submissions</h3>
        <strong>{summary.data.submissions}</strong>
        <p>Each stored report is one submission.</p>
        {summary.data.status === "partial" && <p className="warning">Partial summary</p>}
        {summary.data.warnings?.map((warning, index) => (
          <p className="warning" key={index}>
            {warning}
          </p>
        ))}
      </Card>
      <Card padding={20}>
        <h3>
          Daily submissions <span className="muted">UTC</span>
        </h3>
        <div className="buckets" role="region" tabIndex={0} aria-label="Daily submission counts">
          {summary.data.daily.length ? (
            summary.data.daily.map((item) => (
              <div className="bucket" key={item.date}>
                <span>{item.date}</span>
                <strong>{item.submissions}</strong>
              </div>
            ))
          ) : (
            <p className="muted">No submissions</p>
          )}
        </div>
      </Card>
      <Card padding={20}>
        <h3>Top contexts</h3>
        <div className="buckets" role="region" tabIndex={0} aria-label="Context submission counts">
          {summary.data.contexts.length ? (
            summary.data.contexts.map((item) => (
              <div
                className="bucket"
                key={item.context === null ? "null" : `context:${item.context}`}
              >
                <span>{valueOrUnknown(item.context)}</span>
                <strong>{item.submissions}</strong>
              </div>
            ))
          ) : (
            <p className="muted">No submissions</p>
          )}
        </div>
      </Card>
      <p className="summary-note">
        Counts use the list’s filters and cutoff. Retention or concurrent commits can change totals
        between requests.
      </p>
    </div>
  )
}
