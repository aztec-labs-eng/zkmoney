import { marked } from "marked"
import { useEffect, useMemo } from "react"
import { DocNav } from "./DocNav"
import type { DocPage } from "./docs"

/**
 * Renders a bundled markdown doc beside the documentation sidebar. The source is our own
 * repo-committed docs, so the HTML needs no sanitizing.
 */
export function DocView({ page, path }: { page: DocPage; path: string }) {
  const html = useMemo(() => marked.parse(page.markdown, { async: false }), [page])

  useEffect(() => {
    document.title = page.title
  }, [page])

  return (
    <main className="dlw-main dlw-main--doc">
      <div className="dlw-doc-layout">
        <DocNav currentPath={path} />
        <article className="dlw-doc" dangerouslySetInnerHTML={{ __html: html }} />
      </div>
    </main>
  )
}
