import { chromium } from "@playwright/test"

const DIST = "/mnt/user-data/joe/obsidion-wallet/packages/mail-extension/dist"
const headless = process.env.SPIKE_HEADLESS === "1"
const profile = `/tmp/spike-profile-${headless ? "hl" : "hd"}`

const ctx = await chromium.launchPersistentContext(profile, {
  channel: "chromium",
  headless,
  args: [
    `--disable-extensions-except=${DIST}`,
    `--load-extension=${DIST}`,
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--disable-gpu",
  ],
})
console.log("launched, headless=", headless)
let [sw] = ctx.serviceWorkers()
if (!sw) {
  try {
    sw = await ctx.waitForEvent("serviceworker", { timeout: 20000 })
  } catch {
    console.log("NO SERVICE WORKER EVENT")
  }
}
console.log("serviceworkers:", ctx.serviceWorkers().map((w) => w.url()))
if (sw) {
  const id = sw.url().split("/")[2]
  console.log("extension id:", id)
  const page = await ctx.newPage()
  page.on("console", (m) => console.log("  [page]", m.text()))
  await page.goto(`chrome-extension://${id}/prove.html`)
  console.log("prove.html title:", await page.title())
  console.log(
    "probe:",
    JSON.stringify(await page.evaluate(() => window.invoiceProve.probe())),
  )
}
await ctx.close()
