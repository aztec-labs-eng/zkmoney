import { chromium } from "@playwright/test"
const DIST = "/mnt/user-data/joe/obsidion-wallet/packages/mail-extension/dist"
const ctx = await chromium.launchPersistentContext("/tmp/spike-profile-att", {
  channel: "chromium", headless: true,
  args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
})
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker", { timeout: 20000 }))
await sw.evaluate(() => chrome.offscreen.createDocument({ url: "prove.html", reasons: ["WORKERS"], justification: "spike" }))
for (let i = 0; i < 6; i++) {
  await new Promise((r) => setTimeout(r, 1000))
  console.log(i, "pages:", ctx.pages().map((p) => p.url()), "bg:", ctx.backgroundPages().map((p) => p.url()))
}
console.log("--- browser cdp ---")
const cdp = await ctx.browser().newBrowserCDPSession()
const { targetInfos } = await cdp.send("Target.getTargets")
const t = targetInfos.find((x) => x.url.endsWith("prove.html"))
console.log("target:", JSON.stringify(t))
try {
  const attached = await cdp.send("Target.attachToTarget", { targetId: t.targetId, flatten: true })
  console.log("attached:", JSON.stringify(attached))
} catch (e) { console.log("attach failed:", e.message.split("\n")[0]) }
await ctx.close()
