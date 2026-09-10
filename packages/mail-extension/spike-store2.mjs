import { chromium } from "@playwright/test"
const DIST = "/mnt/user-data/joe/obsidion-wallet/packages/mail-extension/dist"
const ctx = await chromium.launchPersistentContext("/tmp/spike-profile-store2", {
  channel: "chromium", headless: true,
  args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
})
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker", { timeout: 20000 }))
const id = sw.url().split("/")[2]

// The same page as an ordinary tab: does the script itself work?
const tab = await ctx.newPage()
tab.on("console", (m) => console.log("  [tab]", m.type(), m.text()))
tab.on("pageerror", (e) => console.log("  [tab error]", e.message))
await tab.goto(`chrome-extension://${id}/storeprobe.html`)
await new Promise((r) => setTimeout(r, 3000))
console.log("as a tab:", JSON.stringify(await tab.evaluate(async () => (await chrome.storage.local.get("probe.beat"))["probe.beat"])))
await chromeClear(tab)
await tab.close()

// And as an offscreen document.
await sw.evaluate(() => chrome.offscreen.createDocument({ url: "storeprobe.html", reasons: ["WORKERS"], justification: "spike" }))
await new Promise((r) => setTimeout(r, 4000))
const reader = await ctx.newPage()
await reader.goto(`chrome-extension://${id}/popup.html`)
console.log("as offscreen:", JSON.stringify(await reader.evaluate(async () => (await chrome.storage.local.get("probe.beat"))["probe.beat"])))
await ctx.close()

async function chromeClear(page) { await page.evaluate(() => chrome.storage.local.remove("probe.beat")) }
