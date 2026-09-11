import { useCallback, useState } from "react"
import type { CloudConsoleQuery, CloudConsoleSourceDescriptor } from "@obsidion/core/types"
import {
  CloudConsoleClient,
  cloudConsoleQueryKey,
  useCloudConsoleResource,
  type CloudConsoleScope,
} from "@obsidion/front-core/cloud-console"
import { Failure, Loading, valueOrUnknown } from "./States"
import { Collapse, usePreviousReady } from "./Motion"
import { contextTone, stagger } from "./Visuals"
import type { Filters } from "./navigation"

export function Summary({
  client,
  scope,
  query,
  source,
  expanded,
  refreshing,
  listRevision,
  narrow,
}: {
  client: CloudConsoleClient
  scope: CloudConsoleScope
  query: CloudConsoleQuery
  source: CloudConsoleSourceDescriptor
  expanded: boolean
  refreshing: boolean
  listRevision: number
  narrow: (filters: Filters) => void
}) {
  const [revision, setRevision] = useState(0)
  const [allContexts, setAllContexts] = useState(false)
  const load = useCallback(
    (signal: AbortSignal) => client.summary(scope, query, signal),
    [client, scope, query],
  )
  const summary = useCloudConsoleResource(
    cloudConsoleQueryKey(scope, `summary:${listRevision}:${revision}`, query),
    load,
  )
  const data = usePreviousReady(summary)
  if (summary.status === "error")
    return <Failure error={summary.error} retry={() => setRevision((n) => n + 1)} />
  if (!data) return expanded ? <Loading label="Loading submission summary…" /> : null
  const pending = refreshing || summary.status === "loading"
  const partial = data.status === "partial"
  const maximum = data.daily.reduce(
    (max, item) => (BigInt(item.submissions) > max ? BigInt(item.submissions) : max),
    1n,
  )
  const from = query.from ?? new Date(Date.parse(query.asOf!) - 7 * 86_400_000).toISOString()
  const to = query.to ?? query.asOf!
  const contexts = allContexts ? data.contexts : data.contexts.slice(0, 4)
  return (
    <>
      {data.status === "partial" && (
        <p className="warning" role="status">
          Partial summary. Counts may be incomplete.
        </p>
      )}
      {data.warnings?.map((warning, index) => (
        <p className="warning" key={index}>
          {warning}
        </p>
      ))}
      <Collapse expanded={expanded}>
        <div className="summary-strip" aria-busy={pending}>
          <div className="count-card">
            <h3>Matching submissions</h3>
            <strong>
              {data.submissions}
              {partial ? "*" : ""}
            </strong>
            <span className="muted">
              {partial ? "Incomplete summary" : "For the selected filters"}
            </span>
          </div>
          <div className="daily-summary">
            <h3>
              Daily submissions{partial ? " · partial" : ""} <span className="muted">UTC</span>
            </h3>
            <div
              className="daily-chart"
              role="region"
              tabIndex={0}
              aria-label="Daily submission counts"
            >
              {data.daily.length ? (
                data.daily.map((item, index) => {
                  const dayFrom = `${item.date}T00:00:00.000Z`
                  const dayTo = new Date(Date.parse(dayFrom) + 86_400_000).toISOString()
                  const start = Date.parse(dayFrom) > Date.parse(from) ? dayFrom : from
                  const end = Date.parse(dayTo) < Date.parse(to) ? dayTo : to
                  const enabled =
                    source.filters.includes("from") &&
                    source.filters.includes("to") &&
                    Date.parse(start) < Date.parse(end)
                  const height = `${Number((BigInt(item.submissions) * 1000n) / maximum) / 10}%`
                  return (
                    <div className="chart-column" key={item.date} style={stagger(index, 25, 150)}>
                      <button
                        type="button"
                        className="day-bar"
                        data-count={item.submissions}
                        disabled={!enabled}
                        aria-label={`${item.date}: ${item.submissions} submissions${
                          enabled ? ", filter to this day" : ""
                        }`}
                        title={`${item.date} · ${item.submissions} submissions`}
                        onClick={() => narrow({ from: start, to: end })}
                      >
                        <span key={data.asOf} style={{ height }} />
                      </button>
                      <span className="chart-date">{item.date.slice(5)}</span>
                    </div>
                  )
                })
              ) : (
                <p className="muted">No submissions</p>
              )}
            </div>
          </div>
          <div className="context-summary">
            <h3>Top contexts{partial ? " · partial" : ""}</h3>
            <div
              className="context-buckets"
              role="region"
              tabIndex={0}
              aria-label="Context submission counts"
            >
              {contexts.length ? (
                contexts.map((item) => (
                  <div
                    className="context-bucket"
                    data-context-tone={contextTone(item.context)}
                    key={item.context === null ? "null" : `context:${item.context}`}
                  >
                    {item.context !== null && source.filters.includes("context") ? (
                      <button
                        className="text-button"
                        title={item.context}
                        onClick={() => narrow({ context: item.context! })}
                      >
                        <span className="context-dot" aria-hidden="true" />
                        {item.context}
                      </button>
                    ) : (
                      <span>{valueOrUnknown(item.context)}</span>
                    )}
                    <strong>{item.submissions}</strong>
                  </div>
                ))
              ) : (
                <p className="muted">No submissions</p>
              )}
            </div>
            {data.contexts.length > 4 && (
              <button
                className="text-button all-contexts"
                aria-expanded={allContexts}
                onClick={() => setAllContexts(!allContexts)}
              >
                {allContexts ? "Show top four" : `All ${data.contexts.length} contexts`}{" "}
                <span aria-hidden="true">↗</span>
              </button>
            )}
          </div>
          <p className="summary-note">
            {pending
              ? "Refreshing summary… Previous counts remain visible."
              : "Counts use the list’s filters and cutoff. Retention or concurrent commits can change totals between requests."}
          </p>
        </div>
      </Collapse>
    </>
  )
}
