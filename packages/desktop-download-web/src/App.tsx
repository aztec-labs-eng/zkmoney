import { useMemo } from "react"
import { DocView } from "./DocView"
import { DOC_PAGES } from "./docs"
import { Downloads } from "./sections/Downloads"
import { Hero } from "./sections/Hero"
import { SmallPrint } from "./sections/SmallPrint"
import { Verify } from "./sections/Verify"
import { useLatest } from "./latest"
import { detectPlatform } from "./platform"

/**
 * Route by pathname at load — /guide and /how-it-works are the bundled docs, everything else is
 * the download page. Docs are plain <a> navigations (each load is a route pick, no client
 * router); vercel.json rewrites those paths to index.html on the deployed slot.
 */
function currentDoc() {
  const path = window.location.pathname.replace(/\/+$/, "") || "/"
  return DOC_PAGES[path] ?? null
}

function DownloadPage() {
  const state = useLatest()
  const detected = useMemo(detectPlatform, [])

  return (
    <main className="dlw-main">
      <Hero />
      <Downloads state={state} detected={detected} />
      <Verify state={state} detected={detected} />
      <SmallPrint />
    </main>
  )
}

export function App() {
  const doc = useMemo(currentDoc, [])

  return (
    <div className="dlw-page">
      <div className="dlw-bg" aria-hidden="true">
        <div className="dlw-bg__glow" />
      </div>
      {doc ? <DocView page={doc} /> : <DownloadPage />}
    </div>
  )
}
