import { chromium } from "@playwright/test"
const DIST = "/mnt/user-data/joe/obsidion-wallet/packages/mail-extension/dist"
const T0 = Date.now()
const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(0)}s]`, ...a)

const ctx = await chromium.launchPersistentContext("/tmp/spike-profile-store", {
  channel: "chromium", headless: true,
  args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
})
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker", { timeout: 20000 }))
const id = sw.url().split("/")[2]
await sw.evaluate(() => chrome.offscreen.createDocument({ url: "storeprobe.html", reasons: ["WORKERS"], justification: "spike" }))
log("offscreen storeprobe created; no tabs open")

const cdp = await ctx.browser().newBrowserCDPSession()
const targets = async () => (await cdp.send("Target.getTargets")).targetInfos
// A tab exists only for the few hundred ms it takes to read, so nothing keeps the document company.
const read = async () => {
  const page = await ctx.newPage()
  await page.goto(`chrome-extension://${id}/popup.html`)
  const beat = await page.evaluate(async () => (await chrome.storage.local.get("probe.beat"))["probe.beat"])
  await page.close()
  return beat
}
let stopped = false
for (let i = 0; i < 26; i++) {
  const t = await targets()
  const beat = await read()
  const off = t.some((x) => x.type === "background_page" && x.url.endsWith("storeprobe.html"))
  log(
    `offscreen=${off} sw=${t.some((x) => x.type === "service_worker")}`,
    beat
      ? `iter=${beat.iter} ticks=${beat.ticks} storage=${beat.storage} beatAgeMs=${Date.now() - beat.at} coi=${beat.crossOriginIsolated} sab=${beat.sharedArrayBuffer} cores=${beat.hardwareConcurrency} vis=${beat.visibility}`
      : "no beat written",
  )
  if (!off) { log("OFFSCREEN DOCUMENT CLOSED"); break }
  if (!stopped && Date.now() - T0 > 120_000) {
    stopped = true
    await cdp.send("ServiceWorker.enable").catch(() => {})
    await cdp.send("ServiceWorker.stopAllWorkers").catch((e) => log("stopAllWorkers:", e.message.split("\n")[0]))
    log("stopped the service worker")
  }
  await new Promise((r) => setTimeout(r, 30_000))
}
await ctx.close()
