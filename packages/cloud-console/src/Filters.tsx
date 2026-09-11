import { useEffect, useState } from "react"
import type { CloudConsoleFilter, CloudConsoleSourceDescriptor } from "@obsidion/core/types"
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
}: {
  source: CloudConsoleSourceDescriptor
  values: FilterValues
  apply: (values: FilterValues) => void
}) {
  const [draft, setDraft] = useState(values)
  const [error, setError] = useState("")
  useEffect(() => {
    setDraft(values)
    setError("")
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
  return (
    <form className="filters" onSubmit={submit}>
      <div className="filter-heading">
        <h2>Find reports</h2>
        <span className="muted">Default: last 7 days · UTC</span>
      </div>
      {source.capabilities.search && source.filters.includes("search") && (
        <label className="search-field">
          Search title or message
          <input
            type="search"
            placeholder="Literal text, at least 3 characters"
            maxLength={1000}
            value={draft.search ?? ""}
            onChange={(event) => update("search", event.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
          <span className="field-hint">
            Search text stays in this tab and is sent only in request bodies.
          </span>
        </label>
      )}
      <div className="filter-grid">
        {fields
          .filter((field) => source.filters.includes(field.key))
          .map(({ key, label, placeholder, maxLength }) => (
            <label key={key}>
              {label}
              <input
                type={key === "from" || key === "to" ? "datetime-local" : "text"}
                step={key === "from" || key === "to" ? "1" : undefined}
                inputMode={key === "reportId" ? "numeric" : undefined}
                maxLength={maxLength}
                placeholder={placeholder}
                value={
                  key === "from" || key === "to"
                    ? (draft[key] ?? "").replace(/Z$/, "")
                    : draft[key] ?? ""
                }
                onChange={(event) =>
                  update(
                    key,
                    event.target.value && (key === "from" || key === "to")
                      ? `${
                          event.target.value.length === 16
                            ? event.target.value + ":00"
                            : event.target.value
                        }Z`
                      : event.target.value,
                  )
                }
                autoComplete="off"
              />
            </label>
          ))}
      </div>
      {error && (
        <p className="validation" role="alert">
          {error}
        </p>
      )}
      <div className="filter-actions">
        <button className="primary" type="submit">
          Apply filters
        </button>
        <button
          type="button"
          onClick={() => {
            setDraft({})
            setError("")
            apply({})
          }}
        >
          Reset
        </button>
        <span className="muted">Metadata filters match exact values.</span>
      </div>
    </form>
  )
}
