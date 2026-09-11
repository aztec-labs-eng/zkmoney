import { useEffect, useId, useState } from "react"
import type { CloudConsoleFilter, CloudConsoleSourceDescriptor } from "@obsidion/core/types"
import { Collapse } from "./Motion"
import { Icon } from "./Visuals"
import { supportedFilters, type Filters as FilterValues } from "./navigation"

const fields: {
  key: CloudConsoleFilter
  label: string
  placeholder: string
  maxLength?: number
}[] = [
  { key: "from", label: "From (UTC, inclusive)", placeholder: "Last 7 days" },
  { key: "to", label: "To (UTC, exclusive)", placeholder: "Now" },
  { key: "platform", label: "Platform", placeholder: "All platforms", maxLength: 512 },
  {
    key: "appVersion",
    label: "App version / full SHA",
    placeholder: "All versions",
    maxLength: 512,
  },
  { key: "context", label: "Context", placeholder: "All contexts", maxLength: 512 },
  { key: "reportId", label: "Report ID", placeholder: "Exact decimal ID", maxLength: 19 },
]

export function Filters({
  source,
  values,
  apply,
  refresh,
  refreshing,
}: {
  source: CloudConsoleSourceDescriptor
  values: FilterValues
  apply: (values: FilterValues) => void
  refresh: () => void
  refreshing: boolean
}) {
  const [draft, setDraft] = useState(values)
  const [error, setError] = useState("")
  const advancedId = useId()
  const hasAdvanced = (filters: FilterValues) =>
    fields.some(({ key }) => key !== "platform" && Boolean(filters[key]))
  const [expanded, setExpanded] = useState(() => hasAdvanced(values))
  useEffect(() => {
    setDraft(values)
    setError("")
    if (hasAdvanced(values)) setExpanded(true)
  }, [values])
  const update = (key: CloudConsoleFilter, value: string) =>
    setDraft((current) => ({ ...current, [key]: value }))
  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    const next = supportedFilters(draft, source)
    if (next.search && [...next.search].length < 3) {
      setError("Enter at least three search characters.")
      return
    }
    if (
      next.reportId &&
      (!/^[1-9][0-9]{0,18}$/.test(next.reportId) || BigInt(next.reportId) > 9223372036854775807n)
    ) {
      setError("Enter a positive decimal report ID.")
      return
    }
    const to = next.to ? Date.parse(next.to) : Date.now()
    if (next.to && !next.from && Number.isFinite(to) && source.filters.includes("from"))
      next.from = new Date(to - 7 * 86_400_000).toISOString()
    const from = next.from ? Date.parse(next.from) : undefined
    if (
      (from !== undefined &&
        (!Number.isFinite(from) || from >= to || to - from > 90 * 86_400_000)) ||
      !Number.isFinite(to)
    ) {
      setError("Use a valid UTC range of up to 90 days.")
      return
    }
    setError("")
    apply(next)
  }
  const renderField = ({ key, label, placeholder, maxLength }: (typeof fields)[number]) => (
    <label key={key} className={key === "platform" ? "platform-field" : undefined}>
      <span className={key === "platform" ? "sr-only" : undefined}>{label}</span>
      <input
        type={key === "from" || key === "to" ? "datetime-local" : "text"}
        step={key === "from" || key === "to" ? "1" : undefined}
        inputMode={key === "reportId" ? "numeric" : undefined}
        maxLength={maxLength}
        placeholder={placeholder}
        value={
          key === "from" || key === "to" ? (draft[key] ?? "").replace(/Z$/, "") : draft[key] ?? ""
        }
        onChange={(event) =>
          update(
            key,
            event.target.value && (key === "from" || key === "to")
              ? `${
                  event.target.value.length === 16 ? event.target.value + ":00" : event.target.value
                }Z`
              : event.target.value,
          )
        }
        autoComplete="off"
      />
    </label>
  )
  return (
    <form className="filters" onSubmit={submit} aria-label="Find reports">
      <div className="query-bar">
        {source.capabilities.search && source.filters.includes("search") && (
          <label className="search-field">
            <span className="sr-only">Search title or message</span>
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              aria-hidden="true"
            >
              <circle cx="10" cy="10" r="6" />
              <path d="m15 15 5 5" />
            </svg>
            <input
              type="search"
              placeholder="Search title or message…"
              maxLength={1000}
              value={draft.search ?? ""}
              onChange={(event) => update("search", event.target.value)}
              autoComplete="off"
              spellCheck={false}
              aria-describedby="search-hint"
            />
          </label>
        )}
        <button className="primary" type="submit">
          Apply filters
        </button>
        {source.filters.some((key) => key === "from" || key === "to") && (
          <label className="range-field">
            <span className="sr-only">Time range</span>
            <select
              value={draft.from || draft.to ? "custom" : "default"}
              onChange={(event) => {
                if (event.target.value === "default")
                  setDraft((current) => ({ ...current, from: "", to: "" }))
                else setExpanded(true)
              }}
              onClick={() => {
                if (draft.from || draft.to) setExpanded(true)
              }}
            >
              <option value="default">Last 7 days · UTC</option>
              <option value="custom">Custom range…</option>
            </select>
          </label>
        )}
        {source.filters.includes("platform") &&
          renderField(fields.find((field) => field.key === "platform")!)}
        {fields.some(({ key }) => key !== "platform" && source.filters.includes(key)) && (
          <button
            type="button"
            className="more-filters"
            aria-expanded={expanded}
            aria-controls={advancedId}
            onClick={() => setExpanded(!expanded)}
          >
            More filters <Icon name="plus" />
          </button>
        )}
      </div>
      <Collapse expanded={expanded} id={advancedId}>
        <div className="filter-grid">
          {fields
            .filter((field) => field.key !== "platform" && source.filters.includes(field.key))
            .map(renderField)}
          <span className="field-hint">
            UTC ranges can span up to 90 days. Metadata filters match exact values.
          </span>
        </div>
      </Collapse>
      {error && (
        <p className="validation" role="alert">
          {error}
        </p>
      )}
      <div className="filter-footer">
        <div className="filter-status">
          {Object.entries(values)
            .filter(([, value]) => value)
            .map(([key, value]) => (
              <button
                type="button"
                className="filter-chip"
                key={key}
                aria-label={`Remove ${key} filter`}
                onClick={() => {
                  const next = { ...values }
                  delete next[key as CloudConsoleFilter]
                  apply(next)
                }}
              >
                <span>{key === "search" ? `Text: ${value}` : `${key}: ${value}`}</span> ×
              </button>
            ))}
          {!Object.values(values).some(Boolean) && (
            <span className="muted">All submissions · Last 7 days</span>
          )}
          <button
            type="button"
            className="text-button"
            onClick={() => {
              setDraft({})
              setError("")
              apply({})
            }}
          >
            Reset
          </button>
        </div>
        <button
          type="button"
          className="refresh-button"
          aria-label="Refresh"
          aria-disabled={refreshing}
          onClick={() => {
            if (!refreshing) refresh()
          }}
        >
          <Icon name="refresh" /> {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      {source.capabilities.search && source.filters.includes("search") && (
        <span id="search-hint" className="sr-only">
          Literal text, at least 3 characters. Search stays in this tab and is sent only in request
          bodies.
        </span>
      )}
    </form>
  )
}
