import { useEffect } from "react"
import { currentHostname, downloadPageHref } from "./docs"

export function NotFound() {
  useEffect(() => {
    document.title = "Page not found — zk.money"
    const meta = document.createElement("meta")
    meta.name = "robots"
    meta.content = "noindex"
    document.head.appendChild(meta)
    return () => meta.remove()
  }, [])

  return (
    <main className="dlw-main dlw-main--doc">
      <article className="dlw-doc">
        <h1>Page not found</h1>
        <p>This page does not exist.</p>
        <p>
          <a className="dlw-link" href={downloadPageHref(currentHostname())}>
            Download zk.money Desktop
          </a>
        </p>
      </article>
    </main>
  )
}
