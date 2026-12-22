import { mountMetrics, walletHref } from "../metrics"
import { submitSignup } from "./signup"
import { mountWaitlist } from "./waitlist"

const page =
  document.body.dataset.waitlist === "general"
    ? "waitlist"
    : document.body.dataset.waitlist === "app"
    ? "mobile_app"
    : document.body.dataset.waitlist

mountMetrics(document, page)

document.querySelectorAll<HTMLAnchorElement>('a[href^="https://wallet.zk.money"]').forEach((a) => {
  a.href = walletHref(a.href, location.href, document.referrer)
})

mountWaitlist({
  root: document.body,
  submit: (signup) => submitSignup(signup, fetch, location.href, document.referrer, website()),
  href: location.href,
})

function website(): string {
  return document.querySelector<HTMLInputElement>("[data-website]")?.value ?? ""
}
