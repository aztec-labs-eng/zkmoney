import path from "node:path"
import { fileURLToPath } from "node:url"
import { captureTutorial } from "../_kit/lib/capture.mjs"

/**
 * Onboard via a paylink: a visitor with no account opens the link, signs
 * up inside it, and the link is waiting to be claimed when they land.
 *
 * Tier 1 capture — `?demo=` fixtures on the ui-capture server only.
 * flowEntry=visitor re-derives the deterministic link fragment on every
 * load, so `?mock=` can drive the embedded signup wizard without losing
 * the link. No real account, passkey, chain or service.
 *
 *   node capture.mjs            # capture beats + frames into .frames/, shots/
 *
 * Then edit spec.js and `bash ../_kit/tools/build.sh .`
 */
const dir = path.dirname(fileURLToPath(import.meta.url))
const mobile = process.argv.includes("--mobile")

await captureTutorial(dir, {
  scenario: "onboarding",
  bootstrap: "/link?demo=onboarding&flowFixture=no-voucher&flowEntry=visitor",
  variant: mobile ? "mobile" : null,
  viewport: mobile ? { width: 390, height: 844 } : { width: 1920, height: 1080 },
  deviceScaleFactor: mobile ? 3 : 2,
  timeout: 90_000,
  ready: { selector: ".ww-visitor, .ww-invite", state: "visible" },
  steps: [
    { action: "wait", ms: 2500 }, // voucher read + wizard mount settle
    { beat: "visitor", note: "link opens signup: someone sent you" },
    { action: "type", label: "Your tag", value: "demo", first: true },
    { action: "wait", ms: 3200 },
    { beat: "tag", note: "tag picked inside the link" },
    { action: "click", role: "button", name: "Create account", exact: true },
    { action: "wait", ms: 2500 },
    { beat: "after-create", note: "post-tag step" },
    {
      action: "goto",
      path: "/link?demo=onboarding&flowFixture=no-voucher&flowEntry=visitor&mock=deposit&handle=demo",
    },
    { action: "waitFor", selector: ".ww-invite, .ww-visitor" },
    { action: "wait", ms: 1200 },
    { beat: "reg-deposit", note: "deposit panel inside the link" },
    {
      action: "goto",
      path: "/link?demo=onboarding&flowFixture=no-voucher&flowEntry=visitor&mock=funded&handle=demo",
    },
    { action: "waitFor", selector: ".ww-invite, .ww-visitor" },
    { action: "wait", ms: 1200 },
    { beat: "funded", note: "deposit received" },

    // Landing: the stashed link reopens as the claim prompt on Home.
    { action: "goto", path: "/link?demo=funded&flowFixture=success&flowEntry=visitor" },
    { action: "waitFor", role: "button", name: "Accept", exact: true },
    { action: "wait", ms: 800 },
    { beat: "landed-claim", note: "claimed-link prompt on landing" },
    { action: "click", role: "button", name: "Accept", exact: true },
    { action: "waitFor", role: "dialog", name: "Claiming payment", exact: true },
    { beat: "claiming", note: "claim in progress (fixture)" },
    { action: "waitFor", role: "dialog", name: "Claiming payment", exact: true, state: "hidden" },
    { action: "wait", ms: 800 },
    { beat: "home", note: "wallet created, payment received" },
  ],
})
