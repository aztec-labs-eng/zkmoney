import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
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
import { Filters } from "./Filters"
import { Empty, EnvironmentBadge, Failure, Loading, utc, valueOrUnknown } from "./States"
import { supportedFilters, toQuery, type Filters as FilterValues, type Route } from "./navigation"
import { Summary } from "./Summary"
import { DetailPresence } from "./Motion"
import { contextTone, Icon, stagger } from "./Visuals"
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
      <header className="page-header">
        <div>
          <p className="eyebrow">Reports</p>
          <h1>{source?.kind === "error-report" ? "Error reports" : source?.label ?? "Reports"}</h1>
          <p className="muted">Original submissions{source ? ` · ${source.label}` : ""}</p>
        </div>
        <div className="source-bar" data-single={sources.data.length === 1 && Boolean(source)}>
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
          <span className="read-only">
            <Icon name="lock" /> Read only
          </span>
        </div>
      </header>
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
  const [queryRevision, setQueryRevision] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const finishRefresh = useCallback(() => setRefreshing(false), [])
  const focusReturn = useRef<HTMLElement | null>(null)
  const listScroll = useRef(0)
  const previousId = useRef(route.reportId)
  const restoreFocus = useRef(true)
  const [summaryExpanded, setSummaryExpanded] = useState(!route.reportId)
  useLayoutEffect(() => {
    if (route.reportId && previousId.current !== route.reportId) {
      setSummaryExpanded(false)
      if (matchMedia("(max-width: 760px)").matches) window.scrollTo(0, 0)
    } else if (!route.reportId && previousId.current && restoreFocus.current) {
      ;(focusReturn.current?.isConnected
        ? focusReturn.current
        : document.getElementById("results-title")
      )?.focus({ preventScroll: true })
      if (matchMedia("(max-width: 760px)").matches) window.scrollTo(0, listScroll.current)
    }
    previousId.current = route.reportId
    restoreFocus.current = true
  }, [route.reportId])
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
    restoreFocus.current = false
    setSearch(next.search ?? "")
    navigate({
      ...route,
      filters: Object.fromEntries(Object.entries(next).filter(([key]) => key !== "search")),
      reportId: undefined,
    })
    setQueryRevision((n) => n + 1)
    setRefreshing(false)
  }
  const closeDetail = useCallback(() => {
    navigate({ ...route, reportId: undefined })
  }, [route, navigate])
  useEffect(() => {
    if (!source.capabilities.search || !source.filters.includes("search")) setSearch("")
    const compatible = supportedFilters(route.filters, source)
    if (JSON.stringify(compatible) !== JSON.stringify(route.filters))
      navigate({ ...route, filters: compatible }, true)
  }, [source, route, navigate, setSearch])
  return (
    <>
      <Filters
        values={filters}
        source={source}
        apply={apply}
        refreshing={refreshing}
        refresh={() => {
          setRefreshing(source.capabilities.list)
          setRevision((n) => n + 1)
        }}
      />
      <div className={route.reportId ? "report-layout with-detail" : "report-layout"}>
        <section className="results" aria-label={`${environment.label} results`}>
          {source.capabilities.list ? (
            <ReportList
              key={cloudConsoleQueryKey(scope, `list:${queryRevision}`, query)}
              refreshRevision={revision}
              finishRefresh={finishRefresh}
              client={client}
              scope={scope}
              environmentLabel={environment.label}
              source={source}
              query={query}
              selectedId={route.reportId}
              summaryExpanded={!route.reportId || summaryExpanded}
              toggleSummary={() => setSummaryExpanded((expanded) => !expanded)}
              narrow={(next) => apply({ ...filters, ...next })}
              open={(id, element) => {
                focusReturn.current = element
                listScroll.current = window.scrollY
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
        <DetailPresence id={route.reportId}>
          {(id) => (
            <ReportDetail
              key={cloudConsoleRecordKey({ ...scope, id })}
              refreshRevision={revision}
              client={client}
              scope={scope}
              environmentLabel={environment.label}
              source={source}
              id={id}
              close={closeDetail}
            />
          )}
        </DetailPresence>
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
  selectedId,
  summaryExpanded,
  toggleSummary,
  narrow,
  refreshRevision,
  finishRefresh,
}: {
  client: CloudConsoleClient
  scope: CloudConsoleScope
  environmentLabel: string
  source: CloudConsoleSourceDescriptor
  query: ReturnType<typeof toQuery>
  open: (id: string, element: HTMLElement) => void
  retry: () => void
  selectedId?: string
  summaryExpanded: boolean
  toggleSummary: () => void
  narrow: (filters: FilterValues) => void
  refreshRevision: number
  finishRefresh: () => void
}) {
  const [pagination, setPagination] = useState<{
    revision: number
    cursor?: string
    pages: CloudConsolePage[]
  }>({ revision: refreshRevision, pages: [] })
  const sameRevision = pagination.revision === refreshRevision
  const pages = sameRevision ? pagination.pages : []
  const cursor = sameRevision ? pagination.cursor : undefined
  const paginationCutoff = cursor ? pages[0]?.asOf : undefined
  const request = useMemo(
    () => ({ ...query, ...(cursor ? { cursor, asOf: paginationCutoff } : {}) }),
    [query, cursor, paginationCutoff],
  )
  const load = useCallback(
    (signal: AbortSignal) => client.list(scope, request, signal),
    [client, scope, request],
  )
  const result = useCloudConsoleResource(
    cloudConsoleQueryKey(scope, `list:${refreshRevision}`, request),
    load,
  )
  useEffect(() => {
    if (result.status !== "loading") finishRefresh()
    if (result.status === "ready") {
      setPagination((current) => {
        const currentPages = current.revision === refreshRevision ? current.pages : []
        return {
          revision: refreshRevision,
          cursor,
          pages: currentPages.includes(result.data) ? currentPages : [...currentPages, result.data],
        }
      })
    } else if (result.status === "error" && !sameRevision) {
      setPagination({ revision: refreshRevision, pages: [] })
    }
  }, [result, refreshRevision, cursor, sameRevision, finishRefresh])
  const refreshing = !sameRevision && result.status === "loading" && pagination.pages.length > 0
  const visiblePages = refreshing
    ? pagination.pages
    : result.status === "ready" && !pages.includes(result.data)
    ? [...pages, result.data]
    : pages
  const cutoff = visiblePages[0]?.asOf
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
        <Summary
          client={client}
          scope={scope}
          query={summaryQuery}
          source={source}
          expanded={summaryExpanded}
          refreshing={refreshing}
          listRevision={refreshing ? pagination.revision : refreshRevision}
          narrow={narrow}
        />
      )}
      {!source.capabilities.summarize && (
        <p className="muted capability-note">
          Submission summaries are not supported by this source.
        </p>
      )}
      <div className="results-heading">
        <h2 id="results-title" tabIndex={-1}>
          Submissions <EnvironmentBadge label={environmentLabel} environment={scope.environment} />
        </h2>
        {selectedId && source.capabilities.summarize && (
          <button className="text-button" onClick={toggleSummary}>
            {summaryExpanded ? "Hide summary" : "Show summary"}
          </button>
        )}
        <span className="muted">Newest first</span>
      </div>
      {last && (
        <div className="freshness">
          <span role="status">
            {refreshing
              ? `Refreshing ${environmentLabel} reports… Showing previous results.`
              : `${records.length} loaded · ${environmentLabel}`}
          </span>
          <span className="freshness-times">
            <span>Cutoff: {utc(last.asOf)}</span>
            <span>Fetched: {utc(last.fetchedAt)}</span>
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
        <div className="table-scroll" aria-busy={refreshing}>
          {refreshing && <div className="refresh-progress" aria-hidden="true" />}
          <table>
            <caption className="sr-only">
              {environmentLabel} report submissions, newest first
            </caption>
            <thead>
              <tr>
                <th scope="col">Submission</th>
                <th scope="col">Platform</th>
                <th scope="col">Version</th>
                <th scope="col">Stored at · UTC</th>
              </tr>
            </thead>
            <tbody>
              {records.map((record, index) => (
                <tr
                  key={cloudConsoleRecordKey(record)}
                  className={selectedId === record.id ? "selected-row" : undefined}
                  data-context-tone={contextTone(record.context)}
                  style={stagger(index, 20, 100)}
                >
                  <td>
                    <div className="report-title-line">
                      <span className="report-glyph">
                        <Icon name="code" />
                      </span>
                      <div className="report-text">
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
                        <div className="record-meta">
                          <span>#{record.id}</span>
                          <span className="context-label">{valueOrUnknown(record.context)}</span>
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="platform-cell">
                    <span className="platform-tag">{valueOrUnknown(record.platform)}</span>
                  </td>
                  <td className="version" title={valueOrUnknown(record.appVersion)}>
                    <span>{valueOrUnknown(record.appVersion)}</span>
                  </td>
                  <td className="time-cell">
                    <time dateTime={record.timestamp} title={utc(record.timestamp)}>
                      {record.timestamp.slice(11, 19)}
                      <span>{record.timestamp.slice(0, 10)}</span>
                    </time>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {result.status === "loading" ? (
        refreshing ? null : (
          <Loading
            label={
              pages.length
                ? "Loading more submissions…"
                : `Loading ${environmentLabel} submissions…`
            }
          />
        )
      ) : result.status === "error" ? (
        <Failure error={result.error} retry={retry} />
      ) : !records.length ? (
        <Empty title="No matching submissions">Try a wider UTC range or clear the filters.</Empty>
      ) : null}
      {last?.nextCursor && result.status !== "error" && (
        <button
          className="load-more"
          disabled={result.status === "loading"}
          onClick={() => setPagination((current) => ({ ...current, cursor: last.nextCursor }))}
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
