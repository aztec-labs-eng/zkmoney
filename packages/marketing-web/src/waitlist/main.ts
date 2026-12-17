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

// Wallet links carry the visit's tags, as the homepage's do.
document.querySelectorAll<HTMLAnchorElement>('a[href^="https://wallet.zk.money"]').forEach((a) => {
  a.href = walletHref(a.href, location.href, document.referrer)
})

// The tab's session storage keeps the email between the three pages, so the others can fill it in.
const EMAIL_KEY = "zk.money/waitlist-email"

mountWaitlist({
  root: document.body,
  submit: (signup) => submitSignup(signup, fetch, location.href, document.referrer, website()),
  recall: () => {
    try {
      return sessionStorage.getItem(EMAIL_KEY) ?? undefined
    } catch {
      return undefined
    }
  },
  remember: (email) => {
    try {
      sessionStorage.setItem(EMAIL_KEY, email)
    } catch {
      // Storage can be off. The next page then asks for the email again.
    }
  },
  href: location.href,
})

/** The honeypot has no form name, so a no-JavaScript submit sends nothing. */
function website(): string {
  return document.querySelector<HTMLInputElement>("[data-website]")?.value ?? ""
}
