import { useMemo } from "react"
import { DocView } from "./DocView"
import { NotFound } from "./NotFound"
import { currentHostname, resolveRoute } from "./docs"
import { Downloads } from "./sections/Downloads"
import { Hero } from "./sections/Hero"
import { SmallPrint } from "./sections/SmallPrint"
import { Verify } from "./sections/Verify"
import { detectPlatform } from "./platform"

function DownloadPage() {
  const detected = useMemo(detectPlatform, [])

  return (
    <main className="dlw-main">
      <Hero />
      <Downloads detected={detected} />
      <Verify detected={detected} />
      <SmallPrint />
    </main>
  )
}

/**
 * `path` is passed only by the prerender step, which has no `window`. In the browser the prop is
 * omitted and the route comes from the address bar.
 */
export function App({ path }: { path?: string } = {}) {
  const route = useMemo(
    () => resolveRoute(path ?? window.location.pathname, currentHostname()),
    [path],
  )

  return (
    <div className="dlw-page">
      <div className="dlw-bg" aria-hidden="true">
        <div className="dlw-bg__glow" />
      </div>
      {route.kind === "doc" ? (
        <DocView page={route.page} path={route.path} />
      ) : route.kind === "not-found" ? (
        <NotFound />
      ) : (
        <DownloadPage />
      )}
    </div>
  )
}
