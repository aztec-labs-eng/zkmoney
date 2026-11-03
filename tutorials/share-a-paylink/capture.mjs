import path from "node:path"
import { fileURLToPath } from "node:url"
import { captureTutorial, PAYLINK_INFO_SEEN } from "../_kit/lib/capture.mjs"

/**
 * "Share a paylink." — two phones, one link. The sender builds a $100 paylink
 * in their wallet; it lands in a chat; the recipient opens it and claims.
 * Both sides are tier 1 captures on the ui-capture demo server:
 * `?demo=funded` for the sender, `?demo=empty` for the recipient — a fresh
 * wallet, so the claim takes her from $0 to $100.00 with no prior rows.
 * `flowFixture=success` for the signing hand-off, `flowEntry=visitor` for the
 * deterministic link, `balanceFixture` so the balances add up ($250 before the
 * send; $100 after the claim, because the fixture claim credits the feed but
 * never moves the balance), `handle=maya` and `?memo=` so the recipient's
 * wallet is visibly a different person reading the note the sender typed.
 * No real account, passkey, chain or service.
 *
 *   node capture.mjs            # both sides → .frames-sender/ + shots-sender/, etc.
 *   node capture.mjs sender|recipient    # one side
 *
 * Then `node film.mjs --fast` to review, `node film.mjs` for the 4K master.
 */
const dir = path.dirname(fileURLToPath(import.meta.url))
const only = process.argv[2]
const phone = { width: 390, height: 844 }
// The note the visitor fixture replays on the recipient side — both captures type/show this.
const NOTE = "Dinner and groceries for the weekend, including the train tickets home."
// Obviously fictional fresh address for the claim-to-Ethereum form; no history anywhere.
const L1_ADDRESS = "0x9999999999999999999999999999999999999999"
// An iPhone UA puts the signup's passkey step on the phone route ("Create account with
// passkey" in-page) instead of the laptop's "scan this QR" sheet.
const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
// The ticket offer read is a plain account-service GET — the guard blocks it, so the
// capture fulfills it with a well-formed above-threshold offer (50 DAI on a $100 link).
// Fee and minimum are zero: a ticket-funded signup charges no registration fee and asks
// no deposit — the sheet reads "Tag price: Waived" and the link only pays sweep costs.
const DOMAIN_INFO = {
  service: "account",
  registry: "0x" + "2".repeat(40),
  chainId: "31337",
  domainOwner: "0x" + "3".repeat(40),
  domainOwnerPubKey: "0x" + "4".repeat(64),
  goldenTicket: {
    threshold: "50000000000000000000",
    schedule: { fee: "0", minDeposit: "0" },
  },
}

if (!only || only === "sender") {
  await captureTutorial(dir, {
    scenario: "funded",
    localStorage: PAYLINK_INFO_SEEN,
    // The funded scenario opens on $10; the fixture balance covers the $100 link.
    bootstrap: "/?demo=funded&flowFixture=success&balanceFixture=250",
    variant: "sender",
    viewport: phone,
    deviceScaleFactor: 3,
    reducedMotion: "no-preference",
    ready: { selector: ".ww-shell" },
    steps: [
      { action: "wait", ms: 900 },
      { beat: "home", note: "home with money" },
      { action: "click", role: "button", name: "Send", exact: true, first: true },
      { action: "waitFor", role: "button", name: "Send via paylink", exact: true },
      { action: "wait", ms: 500 },
      { beat: "send-menu", note: "send options" },
      { action: "click", role: "button", name: "Send via paylink", exact: true },
      { action: "waitFor", label: "Amount" },
      { action: "wait", ms: 500 },
      { beat: "paylink-new", note: "amount form" },
      { action: "type", label: "Amount", value: "100", delay: 150 },
      { action: "wait", ms: 400 },
      { action: "type", label: "Add note (optional)", value: NOTE, delay: 42 },
      { action: "wait", ms: 500 },
      { beat: "paylink-form", note: "amount + note" },
      { action: "click", role: "button", name: "Next", exact: true },
      { action: "waitFor", text: "Link expiry" },
      { action: "wait", ms: 500 },
      { beat: "paylink-options", note: "expiry" },
      { action: "click", role: "button", name: "Confirm", exact: true },
      { action: "waitFor", text: "No account needed" },
      { action: "wait", ms: 400 },
      { beat: "paylink-review", note: "review: no account needed" },
      { action: "click", role: "button", name: "Create paylink", exact: true },
      { action: "waitFor", text: "Confirm with passkey" },
      { beat: "paylink-sign", note: "passkey confirm (fixture)" },
      // The sheet opens on the pending row and fills in (hash, date, Unclaimed) as the fixture settles.
      { action: "waitFor", selector: '.ww-txd:has-text("Unclaimed") .ww-txd__hash' },
      { action: "wait", ms: 400 },
      { beat: "paylink-created", note: "created link" },
      { action: "click", role: "button", name: "Copy paylink", exact: true },
      { action: "waitFor", role: "button", name: "Copied!", exact: true },
      { action: "wait", ms: 400 },
      { beat: "paylink-copied", note: "copied" },
      { action: "wait", ms: 800 },
    ],
  })
}

if (!only || only === "recipient") {
  await captureTutorial(dir, {
    scenario: "empty",
    // A fresh wallet: $0, empty feed. The fixture claim never moves the balance;
    // seed the post-claim figure so Home adds up. ?handle= makes this Maya's wallet.
    bootstrap: `/link?demo=empty&flowFixture=success&flowEntry=visitor&balanceFixture=100&handle=maya`,
    variant: "recipient",
    viewport: phone,
    deviceScaleFactor: 3,
    reducedMotion: "no-preference",
    timeout: 120_000,
    ready: { role: "button", name: "Accept", exact: true },
    steps: [
      { action: "wait", ms: 800 },
      { beat: "claim-prompt", note: "claim your payment" },
      // The other way to claim: open the Ethereum route, show its form and review, come back.
      { action: "click", text: "Claim to an Ethereum wallet instead" },
      { action: "waitFor", role: "dialog", name: "Claim to an Ethereum wallet", exact: true },
      { action: "wait", ms: 800 },
      { beat: "claim-l1-form", note: "L1 claim: recipient field" },
      { action: "fill", placeholder: "Paste an address", value: L1_ADDRESS },
      { action: "wait", ms: 1800 },
      { beat: "claim-l1-filled", note: "L1 claim: address + fee" },
      { action: "click", role: "button", name: "Claim", exact: true },
      { action: "waitFor", text: "Review your claim" },
      { action: "wait", ms: 600 },
      { beat: "claim-l1-review", note: "L1 claim: review" },
      { action: "click", role: "button", name: "Cancel", exact: true },
      { action: "wait", ms: 500 },
      { action: "click", selector: '[role="dialog"][aria-label="Claim to an Ethereum wallet"] [aria-label="Close"]' },
      { action: "waitFor", role: "dialog", name: "Claim your payment", exact: true },
      { action: "wait", ms: 600 },
      { beat: "claim-prompt-back", note: "back to the claim prompt" },
      { action: "click", role: "button", name: "Accept", exact: true },
      { action: "waitFor", role: "dialog", name: "Claiming payment", exact: true },
      { beat: "claiming", note: "claim in progress (fixture)" },
      { action: "waitFor", role: "dialog", name: "Claiming payment", exact: true, state: "hidden" },
      { action: "wait", ms: 800 },
      { beat: "home", note: "payment received" },
      // The row lands as "Paylink · Pending" first; home-settled marks the moment it
      // reads "Received via paylink" so the film can hold the headline until then.
      { action: "waitFor", text: "Received via paylink" },
      { beat: "home-settled", note: "feed settled" },
      { action: "wait", ms: 2000 },
    ],
  })
}

if (!only || only === "visitor") {
  // The same link opened by someone with no account at all: the choice page, then the
  // ticket-funded signup (choose a tag → create the account the payment pays for).
  // The capture stops at "Create account with passkey" — the WebAuthn ceremony and the
  // registration sweep are real and can't run on fixtures — and the film cuts to the
  // recipient capture's claim prompt, the surface the app brings the claimed link to.
  await captureTutorial(dir, {
    scenario: "onboarding",
    bootstrap: `/link?demo=onboarding&flowFixture=success&flowEntry=visitor&nameFixture=available`,
    variant: "visitor",
    viewport: phone,
    deviceScaleFactor: 3,
    reducedMotion: "no-preference",
    timeout: 120_000,
    contextOptions: { userAgent: IPHONE_UA, isMobile: true, hasTouch: true },
    routeStubs: [{ url: "**/domain/info", json: DOMAIN_INFO }],
    steps: [
      // The offer read decides whether "Receive to zk.money" unlocks — wait for it.
      { action: "wait", ms: 2400 },
      { action: "waitFor", role: "button", name: "Receive to zk.money" },
      { action: "wait", ms: 700 },
      { beat: "choice", note: "open the link: $100, two ways to receive" },
      { action: "click", role: "button", name: "Receive to zk.money" },
      { action: "waitFor", text: "Choose your" },
      { action: "wait", ms: 700 },
      { beat: "tag", note: "signup step 1: choose a @tag" },
      { action: "type", label: "Your tag", value: "maya", delay: 140 },
      { action: "waitFor", role: "button", name: "Claim tag" },
      { action: "wait", ms: 700 },
      { beat: "tag-filled", note: "@maya ready" },
      { action: "click", role: "button", name: "Claim tag" },
      { action: "waitFor", text: "Create account with passkey" },
      { action: "wait", ms: 900 },
      // The no-deposit state: the split shows the paylink covering the tag and fees.
      { beat: "create", note: "signup step 2: the link pays for the account" },
      { action: "wait", ms: 2400 },
    ],
  })
}
