import path from "node:path"
import { fileURLToPath } from "node:url"
import { captureTutorial } from "../_kit/lib/capture.mjs"

/**
 * Add a contact and pay them: tag search → registry resolve → save →
 * Send → amount + note → confirm → passkey → sent.
 *
 * Tier 1 capture — `?demo=` fixtures on the ui-capture server only. The
 * contact resolver and the send itself are deterministic demo fixtures
 * (`newfriend` resolves in contactDemo.ts; contact-pay.ts simulates the
 * operation). No real registry, account, passkey, chain or service.
 *
 *   node capture.mjs            # capture beats + frames into .frames/, shots/
 *
 * Then edit spec.js and `bash ../_kit/tools/build.sh .`
 */
const dir = path.dirname(fileURLToPath(import.meta.url))
const mobile = process.argv.includes("--mobile")

await captureTutorial(dir, {
  scenario: "contact-search",
  bootstrap: "/?demo=contact-search&flowFixture=success",
  variant: mobile ? "mobile" : null,
  viewport: mobile ? { width: 390, height: 844 } : { width: 1920, height: 1080 },
  deviceScaleFactor: mobile ? 3 : 2,
  ready: { selector: ".ww-shell" },
  steps: [
    // Seeded transactions/withdrawals mint notification entries a few seconds
    // after boot; each pops an 8s toast. Hide toasts for the whole story — the
    // send's own "Sent" toast is un-hidden just before it mints.
    {
      action: "eval",
      fn: () => {
        const style = document.createElement("style")
        style.id = "capture-hide-toasts"
        style.textContent = ".ww-notifications__toast{display:none!important}"
        document.head.appendChild(style)
      },
    },
    { action: "wait", ms: 800 },
    { beat: "home", note: "home with money" },
    // Phone layout: primary nav lives inside the "Open menu" dialog.
    ...(mobile
      ? [
          { action: "click", role: "button", name: "Open menu", exact: true },
          { action: "wait", ms: 600 },
          { action: "click", selector: '#wallet-menu >> role=button[name="Contacts"]' },
        ]
      : [{ action: "click", role: "button", name: "Contacts", exact: true }]),
    { action: "wait", ms: 1200 },
    { beat: "contacts", note: "contacts list" },
    // Phone layout keeps the tag search inline on Contacts — no Add contact button.
    ...(mobile
      ? []
      : [
          { action: "click", role: "button", name: "Add contact", exact: true },
          { action: "wait", ms: 700 },
        ]),
    { action: "type", label: "Search @tag", value: "newfriend" },
    { action: "wait", ms: 2500 }, // debounce + fixture registry resolve
    { beat: "search-result", note: "resolved tag, not yet a contact" },
    { action: "click", role: "button", name: "Open @newfriend", exact: false },
    { action: "wait", ms: 1200 },
    { beat: "detail-unsaved", note: "contact page, not saved" },
    { action: "click", role: "button", name: "Add contact", exact: false },
    { action: "wait", ms: 1800 }, // fresh verify + persist
    { beat: "detail-saved", note: "saved to contacts" },
    { action: "click", selector: 'main >> role=button[name="Send"]' },
    { action: "wait", ms: 1200 },
    { beat: "pay-amount", note: "send form, contact identity" },
    { action: "type", label: "Amount", value: "5" },
    { action: "type", label: "Add note (optional)", value: "Coffee!", delay: 60 },
    { beat: "pay-form", note: "amount + note" },
    { action: "click", role: "button", name: "Send funds", exact: true },
    { action: "wait", ms: 1200 },
    { beat: "pay-confirm", note: "confirm sheet" },
    { action: "click", role: "button", name: "Confirm & send", exact: true },
    {
      action: "eval",
      fn: () => document.getElementById("capture-hide-toasts")?.remove(),
    },
    { action: "wait", ms: 1500 },
    { beat: "pay-working", note: "passkey + proving (fixture)" },
    { action: "waitFor", text: "Sent", first: true },
    { action: "wait", ms: 800 },
    { beat: "pay-sent", note: "sent state" },
  ],
})
