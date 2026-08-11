// Warm the browser cache for every bundled PNG once the page has loaded, so art that only
// mounts later (envelope, gift, verify coins, wallet logos, share-card pieces) paints instantly
// the first time its modal or screen appears. SVGs are excluded: all are under Vite's 4KB
// inline limit, so they ship as data URIs with nothing to fetch.
const imageUrls = import.meta.glob<string>("./assets/*.png", {
  eager: true,
  query: "?url",
  import: "default",
})

// The one SVG over Vite's inline limit; globbing all SVGs would duplicate the small ones as
// data URIs in the bundle.
import iconRowInvite from "./assets/icon-row-invite.svg"

function warm() {
  for (const url of [...Object.values(imageUrls), iconRowInvite]) new Image().src = url
}

const whenIdle = (fn: () => void) =>
  "requestIdleCallback" in window ? requestIdleCallback(fn) : setTimeout(fn, 0)

export function preloadImages() {
  if (document.readyState === "complete") whenIdle(warm)
  else window.addEventListener("load", () => whenIdle(warm), { once: true })
}
