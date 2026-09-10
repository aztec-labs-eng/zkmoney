import { chromium } from "@playwright/test"

/** Passive: Target.getTargets never touches the extension, so nothing here keeps anything alive. */
const DIST = "/mnt/user-data/joe/obsidion-wallet/packages/mail-extension/dist"
const T0 = Date.now()
const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(0)}s]`, ...a)

const ctx = await chromium.launchPersistentContext("/tmp/spike-profile-lt", {
  channel: "chromium", headless: true,
  args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
})
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker", { timeout: 20000 }))
const id = sw.url().split("/")[2]
const tab = await ctx.newPage()
await tab.goto(`chrome-extension://${id}/popup.html`)
await sw.evaluate(() => chrome.offscreen.createDocument({ url: "prove.html", reasons: ["WORKERS"], justification: "spike" }))
log("created")
await tab.close()
log("tab closed")

const cdp = await ctx.browser().newBrowserCDPSession()
const look = async () => {
  const { targetInfos } = await cdp.send("Target.getTargets")
  return {
    off: targetInfos.some((t) => t.type === "background_page" && t.url.endsWith("prove.html")),
    sw: targetInfos.some((t) => t.type === "service_worker"),
    pages: targetInfos.filter((t) => t.type === "page").length,
  }
}
let stopped = false
for (let i = 0; i < 90; i++) {
  const s = await look()
  log(`offscreen=${s.off} serviceWorker=${s.sw} pages=${s.pages}`)
  if (!s.off) { log("OFFSCREEN DOCUMENT CLOSED"); break }
  if (!stopped && Date.now() - T0 > 180_000) {
    stopped = true
    await cdp.send("ServiceWorker.enable").catch(() => {})
    await cdp.send("ServiceWorker.stopAllWorkers").catch((e) => log("stopAllWorkers:", e.message.split("\n")[0]))
    log("asked Chrome to stop the service worker")
  }
  await new Promise((r) => setTimeout(r, 10_000))
}
log("done")
await ctx.close()
