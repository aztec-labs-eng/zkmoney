import { ping, trafficSource, walletHref } from "../metrics"
import { xBrowser } from "../xBrowser"
import { mountOffer } from "./offer"
import { countUrl, readCount, walletUrl } from "./paylinks"

const root = document.querySelector<HTMLElement>("[data-offer]")!
const verify = root.querySelector<HTMLAnchorElement>("[data-verify]")!
verify.href = walletHref(walletUrl(location.hostname), location.href, document.referrer)
const inApp = xBrowser(navigator.userAgent)
// The view waits for the first count, so each visit counts under the offer it saw.
const offer = mountOffer({
  root,
  read: () => readCount(countUrl(location.hostname), fetch),
  every: (ms, run) => setInterval(run, ms),
  hidden: () => document.hidden,
  viewed: (shown) =>
    ping("marketing_landing_view", {
      page: "welcome_back",
      offer: shown,
      source: trafficSource(location.href, document.referrer),
      ...(inApp && { in_app: inApp }),
    }),
})
verify.addEventListener("click", () =>
  ping("marketing_cta_clicked", { cta: "welcome_back_verify", offer: offer() }),
)
