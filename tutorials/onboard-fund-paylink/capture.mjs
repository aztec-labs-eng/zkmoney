import path from "node:path"
import { fileURLToPath } from "node:url"
import { captureTutorial, PAYLINK_INFO_SEEN } from "../_kit/lib/capture.mjs"

/**
 * Getting started: claim a tag, deposit money to the fresh L1 address, send a paylink.
 *
 * Tier 1 capture — `?demo=` fixtures on the ui-capture server only. No real
 * account, passkey, chain or service is touched; L1/service calls die at the
 * `*.ui-capture.invalid` sentinel (see shots/report.json → sentinelBlocked).
 *
 *   node capture.mjs            # capture beats + frames into .frames/, shots/
 *
 * Then edit spec.js and `bash ../_kit/tools/build.sh .`
 */
const dir = path.dirname(fileURLToPath(import.meta.url))
const mobile = process.argv.includes("--mobile")

await captureTutorial(dir, {
  scenario: "onboarding",
  localStorage: PAYLINK_INFO_SEEN,
  bootstrap: "/claim?demo=onboarding",
  variant: mobile ? "mobile" : null,
  viewport: mobile ? { width: 390, height: 844 } : { width: 1920, height: 1080 },
  deviceScaleFactor: mobile ? 3 : 2, // 3840x2160 stills desktop, 1170x2532 mobile
  ready: { selector: ".ww-invite" },
  steps: [
    // ---- onboarding --------------------------------------------------------
    { beat: "invite", note: "tag entry, invitation layout" },
    { action: "type", label: "Your tag", value: "demo", first: true },
    { action: "wait", ms: 3200 }, // availability probe resolves against the fixture
    { beat: "tag", note: "valid tag, Activate enabled" },
    { action: "click", testId: "unlock-access" },
    { action: "wait", ms: 1800 },
    { beat: "claim", note: "instant-access claim card" },
    { action: "click", role: "button", name: "Deposit $", exact: false },
    { action: "wait", ms: 1500 },
    { beat: "passkey", note: "passkey choice card (claim requires it first)" },
    { action: "goto", path: "/claim?demo=onboarding&mock=deposit&handle=demo" },
    { action: "waitFor", selector: ".ww-invite" },
    { action: "wait", ms: 900 },
    { beat: "reg-deposit", note: "claim deposit panel, fresh L1 address" },
    { action: "goto", path: "/claim?demo=onboarding&mock=funded&handle=demo" },
    { action: "waitFor", selector: ".ww-invite" },
    { action: "wait", ms: 900 },
    { beat: "funded", note: "deposit received" },

    // ---- in-wallet deposit -------------------------------------------------
    { action: "goto", path: "/?demo=funded&flowFixture=success" },
    { action: "waitFor", selector: ".ww-shell" },
    { action: "wait", ms: 900 },
    { beat: "home", note: "home with money" },
    { action: "click", role: "button", name: "Deposit", exact: true, first: true },
    { action: "waitFor", selector: ".ww-deposit-disclaimer" },
    { beat: "deposit-notice", note: "privacy notice" },
    { action: "click", role: "button", name: "Got it!", exact: false },
    { action: "wait", ms: 800 },
    { beat: "deposit-address", note: "fresh address + network + fee" },
    { action: "click", role: "button", name: "Show", exact: false },
    { action: "wait", ms: 600 },
    { action: "click", role: "button", name: "Got it!", exact: false },
    { action: "wait", ms: 700 },
    { beat: "qr", note: "one-time-address QR sheet" },

    // ---- paylink ------------------------------------------------------------
    { action: "goto", path: "/?demo=funded" },
    { action: "waitFor", selector: ".ww-shell" },
    { action: "wait", ms: 800 },
    // The "Create payment link" rail banner is desktop-only; on phone the
    // entry is Send → "Send via paylink".
    ...(mobile
      ? [
          { action: "click", role: "button", name: "Send", exact: true, first: true },
          { action: "wait", ms: 600 },
          { action: "click", role: "button", name: "Send via paylink", exact: true },
        ]
      : [{ action: "click", role: "button", name: "Create payment link", exact: true }]),
    { action: "wait", ms: 1000 },
    { beat: "paylink-new", note: "amount form" },
    { action: "type", label: "Amount", value: "8", delay: 140 },
    { action: "type", label: "Add note (optional)", value: "Lunch on Friday", delay: 60 },
    { beat: "paylink-form", note: "amount + note" },
    { action: "click", role: "button", name: "Next", exact: true },
    { action: "wait", ms: 900 },
    { beat: "paylink-options", note: "fee/expiry options" },
    { action: "click", role: "button", name: "Confirm", exact: true },
    { action: "wait", ms: 700 },
    { beat: "paylink-review", note: "review sheet" },
    { action: "click", role: "button", name: "Create paylink", exact: true },
    { action: "wait", ms: 1400 },
    { beat: "paylink-sign", note: "passkey confirm (fixture)" },
    { action: "waitFor", selector: ".ww-txd" },
    { action: "wait", ms: 5000 }, // sheet fields settle to Unclaimed + tx hash
    { action: "waitFor", text: "Unclaimed", first: true },
    { beat: "paylink-created", note: "created link, Copy paylink" },
    { action: "click", role: "button", name: "Copy paylink", exact: true },
    { action: "wait", ms: 800 },
    { beat: "paylink-copied", note: "copied state" },
  ],
})
