import path from "node:path"
import { fileURLToPath } from "node:url"
import { captureTutorial, PAYLINK_INFO_SEEN } from "../_kit/lib/capture.mjs"

/**
 * Send money via paylink: home → Send → Send via paylink → amount + note →
 * expiry → review → one passkey → the link is ready, copy it → what the
 * recipient sees when they open it (no account needed).
 *
 * Tier 1 capture — `?demo=` fixtures on the ui-capture server only.
 * flowFixture=success simulates the sponsored create and its passkey beat;
 * flowEntry=visitor replays a deterministic claimable fragment for the
 * recipient view. No real account, passkey, chain or service.
 *
 *   node capture.mjs            # capture beats + frames into .frames/, shots/
 *
 * Then edit spec.js and `bash ../_kit/tools/build.sh .`
 */
const dir = path.dirname(fileURLToPath(import.meta.url))
const mobile = process.argv.includes("--mobile")

const NOTE = "Weekend groceries"

const hideToasts = {
  action: "eval",
  fn: () => {
    const style = document.createElement("style")
    style.id = "capture-hide-toasts"
    style.textContent = ".ww-notifications__toast{display:none!important}"
    document.head.appendChild(style)
  },
}

await captureTutorial(dir, {
  scenario: "activity",
  localStorage: PAYLINK_INFO_SEEN,
  bootstrap: "/?demo=activity&flowFixture=success",
  variant: mobile ? "mobile" : null,
  viewport: mobile ? { width: 390, height: 844 } : { width: 1920, height: 1080 },
  deviceScaleFactor: mobile ? 3 : 2,
  reducedMotion: "no-preference",
  timeout: 120_000,
  steps: [
    { action: "waitFor", role: "button", name: "Send", exact: true, first: true },
    // Seeded notifications pop as toasts over the top bar; they are not this video's story.
    hideToasts,
    { beat: "home", note: "wallet home: balance and feed" },
    { action: "wait", ms: 2000 },
    { action: "click", role: "button", name: "Send", exact: true, first: true },
    { action: "waitFor", role: "button", name: "Send via paylink", exact: true },
    { beat: "send", note: "send options: tag or paylink" },
    { action: "wait", ms: 1600 },
    { action: "click", role: "button", name: "Send via paylink", exact: true },
    { action: "waitFor", label: "Amount" },
    { beat: "form", note: "amount form" },
    { action: "wait", ms: 900 },
    { action: "type", label: "Amount", value: "100", delay: 140 },
    { action: "wait", ms: 500 },
    { action: "type", label: "Add note (optional)", value: NOTE, delay: 70 },
    { beat: "note", note: "amount + note filled" },
    { action: "wait", ms: 1400 },
    { action: "click", role: "button", name: "Next", exact: true },
    { action: "waitFor", text: "Link expiry" },
    { beat: "expiry", note: "how long the link stays claimable" },
    { action: "wait", ms: 1600 },
    { action: "click", role: "button", name: "Confirm", exact: true },
    { action: "waitFor", role: "button", name: "Create paylink", exact: true },
    // The Recipient row reads "Checking…" until the voucher read settles.
    { action: "waitFor", text: "No account needed" },
    { beat: "review", note: "review sheet" },
    { action: "wait", ms: 2000 },
    { action: "click", role: "button", name: "Create paylink", exact: true },
    { action: "waitFor", text: "Confirm with passkey" },
    { beat: "signing", note: "passkey confirm (fixture)" },
    // The sheet opens on the pending row and fills in (hash, date, Unclaimed) as the fixture settles.
    { action: "waitFor", selector: '.ww-txd:has-text("Unclaimed") .ww-txd__hash' },
    { action: "waitFor", role: "button", name: "Copy paylink", exact: true },
    { action: "wait", ms: 600 },
    { beat: "created", note: "the link is ready" },
    { action: "wait", ms: 1800 },
    { action: "click", role: "button", name: "Copy paylink", exact: true },
    { action: "waitFor", role: "button", name: "Copied!", exact: true },
    { beat: "copied", note: "copied, ready to paste anywhere" },
    { action: "wait", ms: 1600 },

    // ---- the recipient's side ------------------------------------------------
    // The recipient opens the link in their own (just-onboarded) wallet: flowEntry=visitor
    // replays the deterministic claimable fragment ($100, the same note) over their Home.
    { action: "eval", fn: (note) => sessionStorage.setItem("capture.memo", note), arg: NOTE },
    { action: "goto", path: "/link?demo=funded&flowFixture=success&flowEntry=visitor" },
    { action: "waitFor", role: "button", name: "Accept", exact: true },
    hideToasts,
    { action: "wait", ms: 900 },
    { beat: "recipient", note: "the claim prompt the recipient sees" },
    { action: "wait", ms: 2400 },
    { action: "click", role: "button", name: "Accept", exact: true },
    { action: "waitFor", role: "dialog", name: "Claiming payment", exact: true },
    { beat: "claiming", note: "claim in progress (fixture)" },
    { action: "waitFor", role: "dialog", name: "Claiming payment", exact: true, state: "hidden" },
    { action: "wait", ms: 1800 },
    { beat: "received", note: "claimed, back on their home" },
    { action: "wait", ms: 1600 },
  ],
})
