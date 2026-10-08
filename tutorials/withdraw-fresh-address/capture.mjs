import path from "node:path"
import { fileURLToPath } from "node:url"
import { captureTutorial } from "../_kit/lib/capture.mjs"

/**
 * Withdraw to a fresh address: home → Withdraw → the recommended fresh-address
 * card → paste → "Looks fresh" verdict → name it → amount + gas share →
 * review → one passkey covers both burns → the group row lands in the feed.
 *
 * Tier 1 capture — `?demo=` fixtures on the ui-capture server only.
 * flowFixture=success simulates the two sponsored burns (gas ETH leg, then the
 * funds leg) and their passkey beat; the L1 reads behind the verdict come off
 * the demo chain stub. No real account, passkey, chain or service.
 *
 *   node capture.mjs            # capture beats + frames into .frames/, shots/
 *
 * Then edit spec.js and `bash ../_kit/tools/build.sh .`
 */
const dir = path.dirname(fileURLToPath(import.meta.url))
const mobile = process.argv.includes("--mobile")

// Obviously fictional fresh address — it has no history, on the demo chain or anywhere.
const FRESH_ADDRESS = "0x9999999999999999999999999999999999999999"

await captureTutorial(dir, {
  scenario: "activity",
  bootstrap: "/?demo=activity&flowFixture=success",
  variant: mobile ? "mobile" : null,
  viewport: mobile ? { width: 390, height: 844 } : { width: 1920, height: 1080 },
  deviceScaleFactor: mobile ? 3 : 2,
  reducedMotion: "no-preference",
  timeout: 120_000,
  steps: [
    { action: "waitFor", role: "button", name: "Withdraw", exact: true, first: true },
    // Seeded notifications pop as toasts over the top bar; they are not this video's story.
    {
      action: "eval",
      fn: () => {
        const style = document.createElement("style")
        style.id = "capture-hide-toasts"
        style.textContent = ".ww-notifications__toast{display:none!important}"
        document.head.appendChild(style)
      },
    },
    { beat: "home", note: "wallet home: balance and feed" },
    { action: "wait", ms: 2200 },
    { action: "click", role: "button", name: "Withdraw", exact: true, first: true },
    { action: "waitFor", text: "Select withdrawal method" },
    { beat: "method", note: "fresh vs existing address" },
    { action: "wait", ms: 1800 },
    { action: "click", text: "Need a fresh address? See how to create one." },
    { action: "wait", ms: 500 },
    { beat: "howto", note: "where a fresh address comes from" },
    { action: "wait", ms: 1400 },
    { action: "click", role: "button", name: "Withdraw to a fresh address" },
    { action: "waitFor", placeholder: "0x" },
    { beat: "paste", note: "the fresh-address field" },
    { action: "wait", ms: 1300 },
    // A pasted address drops in whole, per the long-input style rule.
    { action: "fill", placeholder: "0x", value: FRESH_ADDRESS },
    { action: "waitFor", text: "Looks fresh", exact: true },
    { beat: "verdict", note: "the history check answers" },
    { action: "wait", ms: 900 },
    // No name: the whole point is not reusing the address.
    { action: "click", role: "button", name: "Continue", exact: true },
    { action: "waitFor", selector: '.ww-fund__amount input' },
    { action: "type", selector: ".ww-fund__amount input", value: "120", delay: 120 },
    { beat: "amount", note: "the funds amount" },
    { action: "wait", ms: 1200 },
    { action: "click", selector: '[role="dialog"][aria-label="Withdraw"] .zkm-amount-chip:has-text("$10")' },
    { beat: "gas", note: "the ETH gas share" },
    { action: "wait", ms: 1600 },
    // Open the Receive-as picker so the stablecoin choices are on camera, then
    // re-select DAI: no state change, and the quote stays settled.
    { action: "click", role: "button", name: "Receive as", exact: true },
    { action: "waitFor", role: "listbox" },
    { beat: "asset", note: "DAI, USDC, USDT or ETH" },
    { action: "wait", ms: 1800 },
    { action: "click", role: "option", name: "DAI" },
    // The Review button stays disabled until both routes price the fee.
    { action: "reachable", role: "button", name: "Review", exact: true },
    { action: "wait", ms: 400 },
    { action: "click", role: "button", name: "Review", exact: true },
    { action: "waitFor", role: "button", name: "Withdraw privately", exact: true },
    { beat: "review", note: "the two-withdrawal review" },
    { action: "wait", ms: 1800 },
    { action: "click", role: "button", name: "Withdraw privately", exact: true },
    { action: "waitFor", text: "Confirm with passkey" },
    { beat: "signing", note: "one passkey covers both burns" },
    // The hand-off navigates home; the group row lands in the feed once the gas
    // record exists, and fills in at -$130 / "Releasing" when both burns are mined.
    { action: "waitFor", selector: '.zkm-activity-row:has-text("0x9999"):has-text("$130")' },
    { action: "waitFor", selector: '.zkm-activity-row:has-text("0x9999"):has-text("Releasing")' },
    { action: "wait", ms: 600 },
    { beat: "feed", note: "the withdrawal group in the feed" },
    { action: "wait", ms: 2400 },
    { action: "click", selector: '.zkm-activity-row:has-text("0x9999")' },
    { action: "waitFor", role: "dialog", name: "Withdrawal details" },
    { action: "waitFor", selector: '[data-leg="funds"]' },
    { action: "wait", ms: 400 },
    { beat: "detail", note: "gas and funds legs in one sheet" },
  ],
})
