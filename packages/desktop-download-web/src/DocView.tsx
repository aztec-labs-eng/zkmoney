import { marked } from "marked"
import { useEffect, useMemo } from "react"
import type { DocPage } from "./docs"

/**
 * Renders a bundled markdown doc as its own page. The source is our own repo-committed docs, so
 * the HTML needs no sanitizing.
 */
export function DocView({ page }: { page: DocPage }) {
  const html = useMemo(() => marked.parse(page.markdown, { async: false }), [page])

  useEffect(() => {
    document.title = page.title
  }, [page])

  return (
    <main className="dlw-main dlw-main--doc">
      <nav className="dlw-doc-nav zkm-type-body-sm">
        <a className="dlw-link" href="/">
          ← Download zk.money Desktop
        </a>
      </nav>
      <article className="dlw-doc" dangerouslySetInnerHTML={{ __html: html }} />
    </main>
  )
}
