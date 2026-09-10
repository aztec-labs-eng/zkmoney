import { chromium } from "@playwright/test"

const DIST = "/mnt/user-data/joe/obsidion-wallet/packages/mail-extension/dist"
const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s]`, ...a)
const T0 = Date.now()

const ctx = await chromium.launchPersistentContext("/tmp/spike-profile-life", {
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

// A tab, as the pay page would be, which asks the worker to open the proving document.
const tab = await ctx.newPage()
await tab.goto(`chrome-extension://${id}/popup.html`)
await sw.evaluate(() =>
  chrome.offscreen.createDocument({ url: "prove.html", reasons: ["WORKERS"], justification: "spike" }),
)
const off = ctx.backgroundPages().find((p) => p.url().endsWith("prove.html")) ??
  (await ctx.waitForEvent("backgroundpage", { timeout: 10000 }))
log("offscreen doc:", off.url())

// What proving needs, measured INSIDE the offscreen document.
log("env:", JSON.stringify(await off.evaluate(() => ({
  crossOriginIsolated,
  sharedArrayBuffer: typeof SharedArrayBuffer !== "undefined",
  hardwareConcurrency: navigator.hardwareConcurrency,
  workers: typeof Worker !== "undefined",
  wasm: typeof WebAssembly !== "undefined",
  visibility: document.visibilityState,
}))))

// A CPU job plus a 1s timer, so throttling and compute are told apart.
await off.evaluate(() => {
  const state = { iter: 0, ticks: 0, lastAt: Date.now(), started: Date.now() }
  window.__job = state
  setInterval(() => state.ticks++, 1000)
  const loop = () => {
    let x = 0
    const t0 = performance.now()
    while (performance.now() - t0 < 200) x += Math.sqrt(x + 1)
    state.iter++
    state.lastAt = Date.now()
    setTimeout(loop, 0)
  }
  loop()
})
const read = async (label) => {
  const j = await off.evaluate(() => window.__job)
  log(label, `iter=${j.iter} ticks=${j.ticks} idleForMs=${Date.now() - j.lastAt}`)
}
await new Promise((r) => setTimeout(r, 5000))
await read("running, tab open")

// The tab goes away, which is the case the user cares about.
await tab.close()
log("tab closed; pages:", ctx.pages().map((p) => p.url()))
await new Promise((r) => setTimeout(r, 10000))
await read("10s after the tab closed")

// And the worker that made it goes away.
const cdp = await ctx.browser().newBrowserCDPSession()
await cdp.send("ServiceWorker.enable").catch((e) => log("ServiceWorker.enable failed:", e.message))
await cdp.send("ServiceWorker.stopAllWorkers").catch((e) => log("stopAllWorkers failed:", e.message))
log("service workers now:", ctx.serviceWorkers().length)
await new Promise((r) => setTimeout(r, 15000))
await read("15s after the service worker was stopped")
log("service workers now:", ctx.serviceWorkers().length)

// Long enough that a 30s idle rule or a 5 minute cap would have fired.
for (const wait of [60, 60, 60, 60, 60]) {
  await new Promise((r) => setTimeout(r, wait * 1000))
  try {
    await read(`+${wait}s`)
  } catch (e) {
    log("offscreen document is GONE:", e.message.split("\n")[0])
    break
  }
}
log("alive at end:", ctx.backgroundPages().map((p) => p.url()))
await ctx.close()
