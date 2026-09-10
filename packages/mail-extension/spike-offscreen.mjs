import { chromium } from "@playwright/test"

const DIST = "/mnt/user-data/joe/obsidion-wallet/packages/mail-extension/dist"
const ctx = await chromium.launchPersistentContext("/tmp/spike-profile-off", {
  channel: "chromium",
  headless: true,
  args: [
    `--disable-extensions-except=${DIST}`,
    `--load-extension=${DIST}`,
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--disable-gpu",
  ],
})
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker", { timeout: 20000 }))
const id = sw.url().split("/")[2]
console.log("ext", id)

// Is chrome.offscreen callable from the service worker, and what does hasDocument say?
const made = await sw.evaluate(async () => {
  const before = await chrome.offscreen.hasDocument()
  await chrome.offscreen.createDocument({
    url: "prove.html",
    reasons: ["WORKERS"],
    justification: "spike",
  })
  return { before, after: await chrome.offscreen.hasDocument() }
})
console.log("hasDocument", made)

// Does Playwright/CDP see the offscreen document as a target?
console.log("pages:", ctx.pages().map((p) => p.url()))
const probe = await ctx.newPage()
await probe.goto(`chrome-extension://${id}/popup.html`)
const cdp = await ctx.newCDPSession(probe)
const targets = await cdp.send("Target.getTargets")
console.log("targets:", JSON.stringify(targets.targetInfos.map((t) => ({ type: t.type, url: t.url })), null, 1))
await ctx.close()
