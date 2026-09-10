import { chromium } from "@playwright/test"
const DIST = "/mnt/user-data/joe/obsidion-wallet/packages/mail-extension/dist"
const ctx = await chromium.launchPersistentContext("/tmp/spike-profile-store3", {
  channel: "chromium", headless: true,
  args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
})
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker", { timeout: 20000 }))
await sw.evaluate(() => {
  globalThis.__seen = []
  chrome.runtime.onMessage.addListener((m) => { if (m?.probe) globalThis.__seen.push(m); return false })
})
await sw.evaluate(() => chrome.offscreen.createDocument({ url: "storeprobe.html", reasons: ["WORKERS"], justification: "spike" }))
for (const wait of [4000, 8000, 20000]) {
  await new Promise((r) => setTimeout(r, wait))
  const seen = await sw.evaluate(() => globalThis.__seen)
  console.log("seen", seen.length, JSON.stringify(seen[seen.length - 1] ?? null))
}
await ctx.close()
