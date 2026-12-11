import { walletHref } from "../metrics"
import { mountOffer } from "./offer"
import { countUrl, readCount, walletUrl } from "./paylinks"

const root = document.querySelector<HTMLElement>("[data-offer]")!
root.querySelector<HTMLAnchorElement>("[data-verify]")!.href = walletHref(
  walletUrl(location.hostname),
  location.href,
  document.referrer,
)
mountOffer({
  root,
  read: () => readCount(countUrl(location.hostname), fetch),
  every: (ms, run) => setInterval(run, ms),
  hidden: () => document.hidden,
})
