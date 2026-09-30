import { useState } from "react"
import { searchDocs } from "./search"

/**
 * Sits above the sidebar's groups and replaces them while a query is running, so the column never
 * holds two lists at once.
 */
export function DocSearch({ children }: { children: React.ReactNode }) {
  const [query, setQuery] = useState("")
  const hits = searchDocs(query)
  const searching = query.trim().length >= 2

  return (
    <>
      <input
        className="dlw-doc-search zkm-type-body-sm"
        type="search"
        value={query}
        placeholder="Search the docs"
        aria-label="Search the docs"
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => event.key === "Escape" && setQuery("")}
      />
      {!searching ? (
        children
      ) : hits.length === 0 ? (
        <p className="dlw-doc-search__empty zkm-type-body-sm">
          No matches. The Privacy Policy and the Terms of Use are not searched.
        </p>
      ) : (
        <ul className="dlw-doc-search__hits">
          {hits.map((hit) => (
            <li key={hit.path}>
              <a className="dlw-doc-search__hit" href={hit.path}>
                <span className="dlw-doc-search__label zkm-type-body-sm">{hit.label}</span>
                <span className="dlw-doc-search__snippet zkm-type-caption">{hit.snippet}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
