import type { ClientModule } from "@docusaurus/types"
import { searchByWorker } from "@easyops-cn/docusaurus-search-local/dist/client/client/theme/searchByWorker"
import { createTracker, ingestUrl, shownPercent, type Send } from "./metrics"

const live = typeof window !== "undefined" && process.env.NODE_ENV === "production"

const SEARCH_INPUT = 'input.navbar__search-input, input[type="search"][name="q"]'
const SEARCH_SETTLE_MS = 1500
const MEASURE_DELAY_MS = 1000

const send: Send = (event, props) => {
  try {
    fetch(ingestUrl(window.location.hostname), {
      method: "POST",
      mode: "no-cors",
      keepalive: true,
      credentials: "omit",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ event, platform: "docs-web", app_version: "1", props }),
    }).catch(() => {})
  } catch {}
}

const tracker = createTracker(
  send,
  async (text) => (await searchByWorker("/", "", text, 1)).length > 0,
)

function measure() {
  if (document.visibilityState !== "visible") return
  const article = document.querySelector("article")
  if (!article) return
  const { top, height } = article.getBoundingClientRect()
  tracker.shown(window.location.pathname, shownPercent(top, height, window.innerHeight))
}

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
