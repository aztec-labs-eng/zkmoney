import { mkdir, writeFile, rm } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

/**
 * Four real wallet screens for the walkthrough film, captured from the running
 * web wallet on the repo's ui-capture demo server. Tier 1: `?demo=activity`
 * fixtures, so no Aztec node, no L1 chain, no passkey, no analytics and no real
 * money. The film composites these stills; it never redraws the product.
 *
 *   node capture.mjs
 */
const dir = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(dir, "../..")
const UICAP = path.join(REPO, "packages/web-wallet/scripts/ui-capture")
const { startCaptureServer } = await import(pathToFileURL(path.join(UICAP, "server.mjs")))
const { loadChromium, localBaseUrl, urlAtOrigin, installCaptureGuard, verificationErrors } =
  await import(pathToFileURL(path.join(UICAP, "capture-support.mjs")))
const { locatorFor, settle, FIXTURE_TIME } = await import(
  pathToFileURL(path.join(UICAP, "plan.mjs")),
)
const { freePort } = await import(pathToFileURL(path.join(REPO, "tutorials/_kit/lib/devserver.mjs")))

const SCENARIO = "activity"
/* 1.6:1, the aspect the film's window frame is cut to. */
const viewport = { width: 1280, height: 800 }
const dsf = 2
const SCREENS = [
  { id: "home", path: "/" },
  { id: "send", path: "/send" },
  { id: "receive", path: "/receive" },
  { id: "deposit", path: "/deposit" },
]

/**
 * Clears what a first visit puts over the product: the arrival toast and the
 * one-time explainer the deposit route raises. Both are real UI a user
 * dismisses; neither belongs in a frame the film never explains.
 */
async function clearOverlays(page) {
  for (let pass = 0; pass < 6; pass++) {
    let acted = false
    const toast = page.locator(".zkm-toast__dismiss").first()
    if (await toast.isVisible().catch(() => false)) {
      await toast.click({ timeout: 2000 }).catch(() => {})
      acted = true
      await page.waitForTimeout(200)
    }
    const gotIt = page.locator('button:has-text("Got it!")').first()
    if (await gotIt.isVisible().catch(() => false)) {
      await gotIt.click({ timeout: 2000 }).catch(() => {})
      acted = true
      await page.waitForTimeout(300)
    }
    if (!acted) return
  }
}

const outDir = path.join(dir, "shots", "screens")
await rm(outDir, { recursive: true, force: true })
await mkdir(outDir, { recursive: true })

const report = { ok: false, scenario: SCENARIO, viewport, deviceScaleFactor: dsf, fixtureTime: FIXTURE_TIME, screens: [] }
const chromium = loadChromium(REPO, process.env.TUTORIAL_BROWSER_CACHE)
const { server, origin } = await startCaptureServer(await freePort())
const base = localBaseUrl(origin)
let browser
try {
  browser = await chromium.launch({
    headless: true,
    args: ["--disable-dev-shm-usage", `--force-device-scale-factor=${dsf}`],
  })
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: dsf,
    colorScheme: "dark",
    reducedMotion: "reduce",
    locale: "en-US",
    timezoneId: "UTC",
    serviceWorkers: "block",
  })
  await context.grantPermissions(["local-network-access"], { origin: base.origin })
  await installCaptureGuard(context, base, report)
  const page = await context.newPage()
  await page.clock.setFixedTime(new Date(FIXTURE_TIME))
  page.setDefaultTimeout(30_000)

  await page.goto(urlAtOrigin(base, `/?demo=${SCENARIO}`), { waitUntil: "domcontentloaded" })
  await locatorFor(page, { selector: ".ww-shell" }).waitFor({ state: "visible" })
  await clearOverlays(page)
  await settle(page)

  for (const screen of SCREENS) {
    if (screen.path !== "/") {
      await page.goto(urlAtOrigin(base, screen.path), { waitUntil: "domcontentloaded" })
      await locatorFor(page, { selector: ".ww-shell" }).waitFor({ state: "visible" })
    }
    await page.waitForTimeout(700)
    await clearOverlays(page)
    await page.waitForTimeout(500)
    await settle(page)
    const file = path.join(outDir, `${screen.id}.png`)
    await page.screenshot({ path: file, caret: "hide", animations: "disabled" })
    report.screens.push({ id: screen.id, path: screen.path, file: path.relative(dir, file) })
    console.log(`Captured ${screen.id} (${screen.path})`)
  }
  const errors = verificationErrors(report)
  if (errors.length) throw new Error(`Capture verification failed:\n${errors.join("\n")}`)
  report.ok = true
} finally {
  await browser?.close()
  await server?.close?.()
}
await writeFile(path.join(dir, "shots", "capture-report.json"), JSON.stringify(report, null, 2))
console.log("Capture complete")
