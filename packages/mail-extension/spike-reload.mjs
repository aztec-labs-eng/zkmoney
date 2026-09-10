import { chromium } from "@playwright/test"
const DIST = "/mnt/user-data/joe/obsidion-wallet/packages/mail-extension/dist"
const T0 = Date.now()
const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(0)}s]`, ...a)
const ctx = await chromium.launchPersistentContext("/tmp/invoice-prove-profile", {
  channel: "chromium", headless: true,
  args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
})
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker", { timeout: 30000 }))
const id = sw.url().split("/")[2]
const body = Array.from({ length: 5220 }, (_, i) => 32 + ((i * 37) % 90))
await sw.evaluate(async ({ id, bytes }) => {
  const stale = Object.keys(await chrome.storage.local.get(null)).filter((k) => k.startsWith("prove."))
  await chrome.storage.local.remove(stale)
  let binary = ""
  for (const b of bytes) binary += String.fromCharCode(b)
  await chrome.storage.local.set({
    [`prove.body.${id}`]: btoa(binary),
    [`prove.job.${id}`]: { id, status: "queued", bytes: bytes.length, bodyHash: null, done: 0, total: 0, note: "queued", attempts: 0, enqueuedAt: Date.now(), startedAt: null, finishedAt: null, beatAt: 0, error: null, resultBytes: 0 },
    "prove.index": [id],
  })
}, { id: "reload-probe", bytes: body })
await sw.evaluate((url) => chrome.offscreen.createDocument({ url, reasons: ["WORKERS"], justification: "t" }), "prove.html?queue=1&threads=16")
// The alarm the enqueue path would have created.
await sw.evaluate(() => chrome.alarms.create("prove.resume", { periodInMinutes: 1 }))
for (const p of ctx.pages()) await p.close()
log("seeded, document open, alarm set")
await new Promise((r) => setTimeout(r, 40000))
log("alarms before reload:", JSON.stringify(await sw.evaluate(() => chrome.alarms.getAll())))
await sw.evaluate(() => chrome.runtime.reload()).catch((e) => log("reload threw:", e.message.split("\n")[0]))
log("reloaded")

const cdp = await ctx.browser().newBrowserCDPSession()
const read = async () => {
  const page = await ctx.newPage()
  await page.goto(`chrome-extension://${id}/popup.html`)
  const out = await page.evaluate(async () => ({
    job: (await chrome.storage.local.get("prove.job.reload-probe"))["prove.job.reload-probe"],
    alarms: await chrome.alarms.getAll(),
  }))
  await page.close()
  return out
}
for (let i = 0; i < 14; i++) {
  const t = (await cdp.send("Target.getTargets")).targetInfos
  log(
    `sw=${t.some((x) => x.type === "service_worker")} doc=${t.some((x) => x.url.includes("prove.html"))}`,
    JSON.stringify(await read()),
  )
  await new Promise((r) => setTimeout(r, 20000))
}
await ctx.close()
