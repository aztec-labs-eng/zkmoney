import type { ClientModule } from "@docusaurus/types"
import { searchByWorker } from "@easyops-cn/docusaurus-search-local/dist/client/client/theme/searchByWorker"
import { createTracker, ingestUrl, shownPercent, type Send } from "./metrics"

// The browser half of src/metrics.ts: feeds the tracker and posts its pings. Only a built site
// reports: the dev server has no search index.
const live = typeof window !== "undefined" && process.env.NODE_ENV === "production"

/** The search inputs of the navbar and of the search page. */
const SEARCH_INPUT = 'input.navbar__search-input, input[type="search"][name="q"]'
/** How long a search input must rest before its text counts as a search. */
const SEARCH_SETTLE_MS = 1500
/** A page that fits the screen never scrolls, so it is measured once it has settled. */
const MEASURE_DELAY_MS = 1000

const send: Send = (event, props) => {
  try {
    // no-cors: the proxy names no origin for this site, and nothing reads the answer. text/plain is
    // the one JSON-carrying type that mode allows. keepalive outlives a click that leaves the page.
    fetch(ingestUrl(window.location.hostname), {
      method: "POST",
      mode: "no-cors",
      keepalive: true,
      credentials: "omit",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ event, platform: "docs-web", app_version: "1", props }),
    }).catch(() => {})
  } catch {
    // A ping never breaks the page.
  }
}

const tracker = createTracker(
  send,
  async (text) => (await searchByWorker("/", "", text, 1)).length > 0,
)

function measure() {
  // A tab in the background shows nothing to anyone.
  if (document.visibilityState !== "visible") return
  const article = document.querySelector("article")
  if (!article) return
  const { top, height } = article.getBoundingClientRect()
  tracker.shown(window.location.pathname, shownPercent(top, height, window.innerHeight))
}

/** Whether Back or Forward caused the route update now under way. */
let viaHistory = false

if (live) {
  let settle: number | undefined
  document.addEventListener(
    "input",
    (event) => {
      const input = event.target
      if (!(input instanceof HTMLInputElement) || !input.matches(SEARCH_INPUT)) return
      tracker.typed(input.value)
      window.clearTimeout(settle)
      settle = window.setTimeout(tracker.settleSearch, SEARCH_SETTLE_MS)
    },
    true,
  )
  window.addEventListener("popstate", () => {
    viaHistory = true
  })
  window.addEventListener("scroll", measure, { passive: true })
  window.addEventListener("resize", measure, { passive: true })
  document.addEventListener("visibilitychange", measure)
}

export const onRouteDidUpdate: ClientModule["onRouteDidUpdate"] = ({ location }) => {
  if (!live) return
  tracker.viewed(location.pathname, location.search, viaHistory)
  viaHistory = false
  window.setTimeout(measure, MEASURE_DELAY_MS)
}
