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

// The warm images stay mounted in a hidden container for the whole session. A detached or
// GC'd preload leaves reuse at the mercy of cache headers (a revalidation request per modal
// open); an attached <img> keeps the resource alive with a live client, so later <img> mounts
// of the same URL attach to it with no request at all.
function warm() {
  const bin = document.createElement("div")
  bin.setAttribute("aria-hidden", "true")
  bin.style.cssText = "position:absolute;width:0;height:0;overflow:hidden"
  for (const url of [...Object.values(imageUrls), iconRowInvite]) {
    const img = new Image()
    img.src = url
    img.decode().catch(() => {})
    bin.appendChild(img)
  }
  document.body.appendChild(bin)
}

const whenIdle = (fn: () => void) =>
  "requestIdleCallback" in window ? requestIdleCallback(fn) : setTimeout(fn, 0)

export function preloadImages() {
  if (document.readyState === "complete") whenIdle(warm)
  else window.addEventListener("load", () => whenIdle(warm), { once: true })
}
