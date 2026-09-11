import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type {
  CloudConsoleEnvironment,
  CloudConsolePage,
  CloudConsoleSourceDescriptor,
} from "@obsidion/core/types"
import {
  CloudConsoleClient,
  cloudConsoleQueryKey,
  cloudConsoleRecordKey,
  useCloudConsoleResource,
  type CloudConsoleScope,
} from "@obsidion/front-core/cloud-console"
import { Card } from "@obsidion/web-ds"
import { Filters } from "./Filters"
import { Empty, EnvironmentBadge, Failure, Loading, utc, valueOrUnknown } from "./States"
import { supportedFilters, toQuery, type Filters as FilterValues, type Route } from "./navigation"
import { Summary } from "./Summary"
import { ReportDetail } from "./ReportDetail"

type Props = {
  environment: CloudConsoleEnvironment
  client: CloudConsoleClient
  route: Route
  navigate: (route: Route, replace?: boolean) => void
  search: string
  setSearch: (search: string) => void
}

export function ReportWorkspace({
  environment,
  client,
  route,
  navigate,
  search,
  setSearch,
}: Props) {
  const [revision, setRevision] = useState(0)
  const load = useCallback(
    (signal: AbortSignal) => client.sources(environment.id, signal),
    [client, environment.id],
  )
  const sources = useCloudConsoleResource(`sources:${environment.id}:${revision}`, load)
  const source =
    sources.status === "ready" ? sources.data.find((item) => item.id === route.sourceId) : undefined
  useEffect(() => {
    if (sources.status !== "ready" || route.sourceId || !sources.data.length) return
    navigate(
      {
        ...route,
        sourceId: sources.data[0].id,
        filters: supportedFilters(route.filters, sources.data[0]),
      },
      true,
    )
  }, [sources, route, navigate])
  if (sources.status === "loading")
    return <Loading label={`Loading ${environment.label} sources…`} />
  if (sources.status === "error")
    return <Failure error={sources.error} retry={() => setRevision((n) => n + 1)} />
  if (!sources.data.length)
    return (
      <Empty title="No sources available">
        No report sources are configured for {environment.label}.
      </Empty>
    )
  return (
    <>
      <div className="source-bar">
        <label htmlFor="source">Source</label>
        <select
          id="source"
          value={route.sourceId ?? ""}
          onChange={(event) => {
            const next = sources.data.find((item) => item.id === event.target.value)!
            navigate({
              ...route,
              sourceId: next.id,
              reportId: undefined,
              filters: supportedFilters(route.filters, next),
            })
          }}
        >
          {!source && (
            <option value={route.sourceId ?? ""}>{route.sourceId ?? "Select a source"}</option>
          )}
          {sources.data.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
        <span className="read-only">Read only</span>
      </div>
      {!source ? (
        <Empty title="Source not available">
          Select a configured source for {environment.label}.
        </Empty>
      ) : (
        <SourceWorkspace
          key={`${environment.id}:${source.id}`}
          {...{ environment, client, route, navigate, source, search, setSearch }}
        />
      )}
    </>
  )
}

function SourceWorkspace({
  environment,
  client,
  route,
  navigate,
  source,
  search,
  setSearch,
}: Props & { source: CloudConsoleSourceDescriptor }) {
  const [revision, setRevision] = useState(0)
  const focusReturn = useRef<HTMLElement | null>(null)
  const scope = useMemo(
    () => ({ environment: environment.id, sourceId: source.id }),
    [environment.id, source.id],
  )
  const filters = useMemo(
    () => supportedFilters({ ...route.filters, search }, source),
    [route.filters, search, source],
  )
  const filterKey = JSON.stringify(filters)
  const query = useMemo(() => toQuery(JSON.parse(filterKey) as FilterValues), [filterKey])
  const apply = (next: FilterValues) => {
    setSearch(next.search ?? "")
    navigate({
      ...route,
      filters: Object.fromEntries(Object.entries(next).filter(([key]) => key !== "search")),
      reportId: undefined,
    })
    setRevision((n) => n + 1)
  }
  const closeDetail = useCallback(() => {
    navigate({ ...route, reportId: undefined })
    requestAnimationFrame(() =>
      (focusReturn.current?.isConnected
        ? focusReturn.current
        : document.getElementById("results-title")
      )?.focus(),
    )
  }, [route, navigate])
  useEffect(() => {
    if (!source.capabilities.search || !source.filters.includes("search")) setSearch("")
    const compatible = supportedFilters(route.filters, source)
    if (JSON.stringify(compatible) !== JSON.stringify(route.filters))
      navigate({ ...route, filters: compatible }, true)
  }, [source, route, navigate, setSearch])
  return (
    <>
      <Card className="filter-card" padding={24}>
        <Filters values={filters} source={source} apply={apply} />
      </Card>
      <div className={route.reportId ? "report-layout with-detail" : "report-layout"}>
        <section className="results" aria-label={`${environment.label} results`}>
          <div className="results-heading">
            <div>
              <h2 id="results-title" tabIndex={-1}>
                Submissions <EnvironmentBadge label={environment.label} />
              </h2>
              <p className="muted">{source.label} · Newest first</p>
            </div>
            <button onClick={() => setRevision((n) => n + 1)}>Refresh</button>
          </div>
          {source.capabilities.list ? (
            <ReportList
              key={cloudConsoleQueryKey(scope, `list:${revision}`, query)}
              client={client}
              scope={scope}
              environmentLabel={environment.label}
              source={source}
              query={query}
              open={(id, element) => {
                focusReturn.current = element
                navigate({ ...route, reportId: id })
              }}
              retry={() => setRevision((n) => n + 1)}
            />
          ) : (
            <Empty title="Listing is not supported">
              This source does not provide a report list.
            </Empty>
          )}
        </section>
        {route.reportId && (
          <ReportDetail
            key={cloudConsoleRecordKey({ ...scope, id: route.reportId })}
            refreshRevision={revision}
            client={client}
            scope={scope}
            environmentLabel={environment.label}
            source={source}
            id={route.reportId}
            close={closeDetail}
          />
        )}
      </div>
    </>
  )
}

function ReportList({
  client,
  scope,
  environmentLabel,
  source,
  query,
  open,
  retry,
}: {
  client: CloudConsoleClient
  scope: CloudConsoleScope
  environmentLabel: string
  source: CloudConsoleSourceDescriptor
  query: ReturnType<typeof toQuery>
  open: (id: string, element: HTMLElement) => void
  retry: () => void
}) {
  const [cursor, setCursor] = useState<string>()
  const [pages, setPages] = useState<CloudConsolePage[]>([])
  const cutoff = pages[0]?.asOf
  const paginationCutoff = cursor ? cutoff : undefined
  const request = useMemo(
    () => ({ ...query, ...(cursor ? { cursor, asOf: paginationCutoff } : {}) }),
    [query, cursor, paginationCutoff],
  )
  const load = useCallback(
    (signal: AbortSignal) => client.list(scope, request, signal),
    [client, scope, request],
  )
  const result = useCloudConsoleResource(cloudConsoleQueryKey(scope, "list", request), load)
  useEffect(() => {
    if (result.status === "ready")
      setPages((current) => (current.includes(result.data) ? current : [...current, result.data]))
  }, [result])
  const visiblePages =
    result.status === "ready" && !pages.includes(result.data) ? [...pages, result.data] : pages
  const last = visiblePages.at(-1)
  const records = [
    ...new Map(
      visiblePages
        .flatMap((page) => page.items)
        .map((record) => [cloudConsoleRecordKey(record), record]),
    ).values(),
  ]
  const summaryQuery = useMemo(() => ({ ...query, asOf: cutoff }), [query, cutoff])
  return (
    <>
      {cutoff && source.capabilities.summarize && (
        <Summary client={client} scope={scope} query={summaryQuery} />
      )}
      {!source.capabilities.summarize && (
        <p className="muted capability-note">
          Submission summaries are not supported by this source.
        </p>
      )}
      {last && (
        <div className="freshness">
          <span>
            {records.length} loaded · {environmentLabel}
          </span>
          <span>
            Cutoff: {utc(last.asOf)}
            <br />
            Fetched: {utc(last.fetchedAt)}
          </span>
        </div>
      )}
      {visiblePages.some((page) => page.status === "partial") && (
        <p className="warning" role="status">
          Partial results. Some submissions may be missing.
        </p>
      )}
      {visiblePages
        .flatMap((page) => page.warnings ?? [])
        .map((warning, index) => (
          <p className="warning" key={index}>
            {warning}
          </p>
        ))}
      {records.length > 0 && (
        <div className="table-scroll">
          <table>
            <caption className="sr-only">
              {environmentLabel} report submissions, newest first
            </caption>
            <thead>
              <tr>
                <th scope="col">Report / time (UTC)</th>
                <th scope="col">Context</th>
                <th scope="col">Platform</th>
                <th scope="col">App version</th>
              </tr>
            </thead>
            <tbody>
              {records.map((record) => (
                <tr key={cloudConsoleRecordKey(record)}>
                  <td>
                    {source.capabilities.get ? (
                      <button
                        className="report-link"
                        onClick={(event) => open(record.id, event.currentTarget)}
                      >
                        {record.title || "Untitled report"}
                      </button>
                    ) : (
                      <span className="report-title">{record.title || "Untitled report"}</span>
                    )}
                    <div className="row-message">{record.message}</div>
                    <div className="record-meta">
                      #{record.id}
                      <br />
                      <time dateTime={record.timestamp}>{utc(record.timestamp)}</time>
                    </div>
                  </td>
                  <td>{valueOrUnknown(record.context)}</td>
                  <td>{valueOrUnknown(record.platform)}</td>
                  <td className="version">{valueOrUnknown(record.appVersion)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {result.status === "loading" ? (
        <Loading label={pages.length ? "Loading more submissions…" : "Loading submissions…"} />
      ) : result.status === "error" ? (
        <Failure error={result.error} retry={retry} />
      ) : !records.length ? (
        <Empty title="No matching submissions">Try a wider UTC range or clear the filters.</Empty>
      ) : null}
      {last?.nextCursor && result.status !== "error" && (
        <button
          className="load-more"
          disabled={result.status === "loading"}
          onClick={() => setCursor(last.nextCursor)}
        >
          Load more
        </button>
      )}
      {last && !last.nextCursor && records.length > 0 && (
        <p className="end-of-results">End of results · {records.length} submissions loaded</p>
      )}
    </>
  )
}
