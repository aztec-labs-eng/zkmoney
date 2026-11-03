import path from "node:path"
import { fileURLToPath } from "node:url"
import { captureTutorial } from "../_kit/lib/capture.mjs"

/**
 * Claim a payment sent to you: open the link while signed in →
 * "Claim your payment" → Accept → passkey → lands in Notifications.
 *
 * Tier 1 capture — `?demo=` fixtures on the ui-capture server only.
 * flowEntry=visitor replays the deterministic direct-claim fragment;
 * flowFixture=success simulates the claim handoff. No real account,
 * passkey, chain or service.
 *
 *   node capture.mjs            # capture beats + frames into .frames/, shots/
 *
 * Then edit spec.js and `bash ../_kit/tools/build.sh .`
 */
const dir = path.dirname(fileURLToPath(import.meta.url))
const mobile = process.argv.includes("--mobile")

await captureTutorial(dir, {
  scenario: "activity",
  bootstrap: "/link?demo=activity&flowFixture=success&flowEntry=visitor",
  variant: mobile ? "mobile" : null,
  viewport: mobile ? { width: 390, height: 844 } : { width: 1920, height: 1080 },
  deviceScaleFactor: mobile ? 3 : 2,
  // The wallet's PXE/contract service boots before the link read resolves —
  // wait on Accept itself (the button reads "Checking…" while timing settles).
  timeout: 120_000,
  ready: { role: "button", name: "Accept", exact: true },
  steps: [
    { beat: "claim-prompt", note: "claim prompt over the wallet" },
    { action: "click", role: "button", name: "Accept", exact: true },
    { action: "waitFor", role: "dialog", name: "Claiming payment", exact: true },
    { beat: "claiming", note: "claim in progress (fixture)" },
    { action: "waitFor", role: "dialog", name: "Claiming payment", exact: true, state: "hidden" },
    { action: "wait", ms: 800 },
    { beat: "handoff", note: "claim handed off to the bell" },
    { action: "click", role: "button", name: "Notifications", exact: false },
    {
      action: "waitFor",
      selector: '.ww-notifications__item:has(.ww-notifications__title:text-is("Received"))',
    },
    { action: "wait", ms: 600 },
    { beat: "notification", note: "Received notification" },
    {
      action: "click",
      selector: '.ww-notifications__item:has(.ww-notifications__title:text-is("Received")) .ww-notifications__row',
    },
    { action: "waitFor", selector: ".ww-txd .ww-txd__hash" },
    { action: "wait", ms: 800 },
    { beat: "tx-detail", note: "claim transaction detail" },
  ],
})
