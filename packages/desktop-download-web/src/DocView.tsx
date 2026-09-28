import { marked } from "marked"
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { DocNav } from "./DocNav"
import { EnclaveImages } from "./EnclaveImagesTable"
import type { DocPage } from "./docs"

/** A page asks for the live enclave-images table with this empty element in its markdown. */
const ENCLAVE_IMAGES_SLOT = "[data-enclave-images]"

/**
 * Renders a bundled markdown doc beside the documentation sidebar. The source is our own
 * repo-committed docs, so the HTML needs no sanitizing. A live widget mounts into its placeholder
 * after the page renders in the browser; the prerender leaves the placeholder empty.
 */
export function DocView({ page, path }: { page: DocPage; path: string }) {
  // One object per page: React rewrites innerHTML whenever this prop's identity changes, which
  // would detach a widget already mounted into the page.
  const html = useMemo(() => ({ __html: marked.parse(page.markdown, { async: false }) }), [page])
  const article = useRef<HTMLElement>(null)
  const [imagesSlot, setImagesSlot] = useState<Element | null>(null)

  useEffect(() => {
    document.title = page.title
  }, [page])

  useLayoutEffect(() => {
    setImagesSlot(article.current?.querySelector(ENCLAVE_IMAGES_SLOT) ?? null)
  }, [html])

  return (
    <main className="dlw-main dlw-main--doc">
      <div className="dlw-doc-layout">
        <DocNav currentPath={path} />
        <article ref={article} className="dlw-doc" dangerouslySetInnerHTML={html} />
        {imagesSlot ? createPortal(<EnclaveImages />, imagesSlot) : null}
      </div>
    </main>
  )
}
