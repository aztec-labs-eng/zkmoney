import path from "node:path"
import { fileURLToPath } from "node:url"
import { captureTutorial, PAYLINK_INFO_SEEN } from "../_kit/lib/capture.mjs"

const dir = path.dirname(fileURLToPath(import.meta.url))
const wait = (ms = 1100) => ({ action: "wait", ms })
const click = (name) => ({ action: "click", role: "button", name, exact: true, first: name === "Send" })
const seen = (name) => ({ action: "waitFor", role: "button", name, exact: true, first: name === "Send" })
const beat = (id) => ({ beat: id })
const visitor = "/link?demo=onboarding&flowFixture=success&flowEntry=visitor&memo=Weekend%20groceries"
const reset = { action: "eval", fn: () => { localStorage.clear(); sessionStorage.clear() } }
const clean = { action: "eval", fn: () => {
  const style = document.createElement("style")
  style.textContent = ".ww-notifications__toast,[data-testid=invite-endpoints],.ww-dev-panel,.ww-dev-toggle,[data-testid=dev-tools]{display:none!important}"
  document.head.appendChild(style)
} }

await captureTutorial(dir, {
  scenario: "funded",
  localStorage: PAYLINK_INFO_SEEN,
  bootstrap: "/?demo=funded&flowFixture=success&balanceFixture=250&handle=demosender",
  viewport: { width: 1920, height: 1080 },
  deviceScaleFactor: 2,
  reducedMotion: "no-preference",
  timeout: 45000,
  routeStubs: [
    { url: "http://account.ui-capture.invalid/domain/info", json: { goldenTicket: { threshold: "10000000000000000000", schedule: { fee: "500000000000000000", minDeposit: "500000000000000000" } } } },
    { url: "http://account.ui-capture.invalid/domain/available**", json: { status: "available", blocked: false } },
  ],
  steps: [
    seen("Send"), clean, wait(), beat("sender"),
    click("Send"), seen("Send via paylink"), wait(700), beat("send"),
    click("Send via paylink"), { action: "waitFor", label: "Amount", exact: true }, wait(700), beat("amount"),
    { action: "type", label: "Amount", exact: true, value: "100", delay: 110 },
    { action: "fill", label: "Add note (optional)", value: "Weekend groceries" }, wait(900), beat("filled"),
    click("Next"), { action: "waitFor", text: "Link expiry", exact: true }, wait(900), beat("expiry"),
    click("Confirm"), seen("Create paylink"), { action: "waitFor", text: "No account needed", exact: true }, wait(1200), beat("review"),
    click("Create paylink"), { action: "waitFor", text: "Confirm with passkey", exact: false }, beat("signing"),
    { action: "waitFor", selector: '.ww-txd:has-text("Unclaimed") .ww-txd__hash' }, seen("Copy paylink"), wait(800), beat("created"),
    click("Copy paylink"), seen("Copied!"), beat("copied"), wait(2500),
    reset, { action: "goto", path: visitor },
    { action: "waitFor", text: "Slower. Public onchain payment.", exact: true }, clean, wait(), beat("recipient-choice"), wait(2000),
    { action: "click", role: "button", name: "Claim to an Ethereum wallet" },
    { action: "waitFor", placeholder: "Paste an address" }, wait(), beat("l1-address"),
    { action: "fill", placeholder: "Paste an address", value: "0x7777777777777777777777777777777777777777" },
    wait(1300), beat("l1-entered"), click("Claim"), seen("Confirm and claim"), wait(1500), beat("l1-review"), wait(1700),
    click("Confirm and claim"), wait(1000), beat("l1-working"),
    { action: "waitFor", text: "You withdrew", exact: true }, wait(1200), beat("l1-status"), wait(3000),
    reset, { action: "goto", path: visitor },
    { action: "waitFor", text: "Slower. Public onchain payment.", exact: true }, clean, wait(), beat("account-choice"), wait(1500),
    { action: "click", role: "button", name: "Receive to zk.money" },
    { action: "waitFor", label: "Your tag", exact: true }, wait(800), beat("tag"),
    { action: "type", label: "Your tag", exact: true, value: "demoreceiver", delay: 85 }, wait(1800), beat("tag-ready"),
    click("Claim tag"), seen("Show QR Code"), wait(1800), beat("account-setup"), wait(3500),
    { action: "eval", fn: () => {
      const row = [...document.querySelectorAll(".ww-signup-step")].map(el => el.textContent).join(" ")
      const amount = row.match(/You'll receive\s*([\d.]+)\s*DAI/)?.[1]
      if (!amount) throw Error("Missing quoted signup balance")
      sessionStorage.setItem("capture.signup-net", amount)
    } },
    beat("setup-cut"),
    { action: "eval", fn: () => {
      const net = sessionStorage.getItem("capture.signup-net")
      localStorage.clear(); sessionStorage.clear()
      sessionStorage.setItem("capture.signup-net", net)
    } },
    { action: "goto", path: "/?demo=fresh&flowFixture=success&balanceFixture=98.38&handle=demoreceiver" },
    seen("Send"), clean, wait(1600),
    { action: "eval", fn: () => {
      if (sessionStorage.getItem("capture.signup-net") !== "98.38") throw Error("Signup quote changed; update the post-setup fixture")
    } },
    beat("account-funded"), wait(4000),
  ],
})
