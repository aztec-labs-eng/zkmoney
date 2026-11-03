import path from "node:path"
import { fileURLToPath } from "node:url"
import { captureTutorial, PAYLINK_INFO_SEEN } from "../_kit/lib/capture.mjs"

/**
 * "Say no more." — two phones, one paylink. Mom builds a $100 paylink in the
 * wallet; the kid opens it and claims it. Both sides are tier 1 captures on
 * the ui-capture demo server: `?demo=funded` fixtures, `flowFixture=success`
 * for the signing hand-off, `flowEntry=visitor` for the deterministic link.
 * No real account, passkey, chain or service.
 *
 *   node capture.mjs            # both sides → .frames-mom/ + shots-mom/, .frames-kid/ + shots-kid/
 *   node capture.mjs mom|kid    # one side
 *
 * Then `node film.mjs --fast` to review, `node film.mjs` for the 4K master.
 */
const dir = path.dirname(fileURLToPath(import.meta.url))
const only = process.argv[2]
const phone = { width: 390, height: 844 }
const NOTE = "Dinner and groceries for the weekend, including the train tickets home."

if (!only || only === "mom") {
  await captureTutorial(dir, {
    scenario: "funded",
    localStorage: PAYLINK_INFO_SEEN,
    // The funded scenario opens on $10; the fixture balance covers the $100 link.
    bootstrap: "/?demo=funded&flowFixture=success&balanceFixture=250",
    variant: "mom",
    viewport: phone,
    deviceScaleFactor: 3,
    ready: { selector: ".ww-shell" },
    steps: [
      { action: "wait", ms: 900 },
      { beat: "home", note: "home with money" },
      { action: "click", role: "button", name: "Send", exact: true, first: true },
      { action: "wait", ms: 700 },
      { beat: "send-menu", note: "send options" },
      { action: "click", role: "button", name: "Send via paylink", exact: true },
      { action: "wait", ms: 1000 },
      { beat: "paylink-new", note: "amount form" },
      { action: "type", label: "Amount", value: "100", delay: 150 },
      { action: "wait", ms: 300 },
      { action: "type", label: "Add note (optional)", value: NOTE, delay: 42 },
      { action: "wait", ms: 500 },
      { beat: "paylink-form", note: "amount + note" },
      { action: "click", role: "button", name: "Next", exact: true },
      { action: "wait", ms: 900 },
      { beat: "paylink-options", note: "expiry" },
      { action: "click", role: "button", name: "Confirm", exact: true },
      { action: "wait", ms: 800 },
      { beat: "paylink-review", note: "review: no account needed" },
      { action: "click", role: "button", name: "Create paylink", exact: true },
      { action: "wait", ms: 1400 },
      { beat: "paylink-sign", note: "passkey confirm (fixture)" },
      { action: "waitFor", selector: ".ww-txd" },
      { action: "wait", ms: 5000 },
      { action: "waitFor", text: "Unclaimed", first: true },
      { beat: "paylink-created", note: "created link" },
      { action: "click", role: "button", name: "Copy paylink", exact: true },
      { action: "wait", ms: 900 },
      { beat: "paylink-copied", note: "copied" },
      { action: "wait", ms: 800 },
    ],
  })
}

if (!only || only === "kid") {
  await captureTutorial(dir, {
    scenario: "funded",
    // The fixture claim never moves the balance; seed the post-claim figure so Home adds up.
    bootstrap: "/link?demo=funded&flowFixture=success&flowEntry=visitor&balanceFixture=110",
    variant: "kid",
    viewport: phone,
    deviceScaleFactor: 3,
    timeout: 120_000,
    ready: { role: "button", name: "Accept", exact: true },
    steps: [
      { action: "wait", ms: 800 },
      { beat: "claim-prompt", note: "claim your payment" },
      { action: "click", role: "button", name: "Accept", exact: true },
      { action: "waitFor", role: "dialog", name: "Claiming payment", exact: true },
      { beat: "claiming", note: "claim in progress (fixture)" },
      { action: "waitFor", role: "dialog", name: "Claiming payment", exact: true, state: "hidden" },
      { action: "wait", ms: 800 },
      { beat: "home", note: "payment received" },
      { action: "wait", ms: 6000 },
      { beat: "home-settled", note: "feed settled" },
    ],
  })
}
