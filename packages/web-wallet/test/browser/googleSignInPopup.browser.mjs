import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { startCaptureServer, walletDir } from "../../scripts/ui-capture/server.mjs"
import {
  installCaptureGuard,
  loadChromium,
  localBaseUrl,
} from "../../scripts/ui-capture/capture-support.mjs"

// The email claim's Google popup under the deployed isolation headers (ULT-1070): the same COOP and
// COEP the host sends, a real popup, and Google stood in for by a routed page on its own origin, so
// the popup leaves the wallet's browsing context group exactly as the real account chooser does.
const GOOGLE_AUTH = /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/
const RELAY_PREFIX = "obsidion-google-"
let server, browser, base
const repo = path.resolve(walletDir, "../..")
const output = await mkdtemp(path.join(tmpdir(), "google-popup-"))

before(
  async () => {
    const chromium = loadChromium(repo, process.env.PLAYWRIGHT_BROWSERS_PATH)
    const started = await startCaptureServer(Number(process.env.GOOGLE_POPUP_PORT ?? 4302), {
      VITE_GOOGLE_CLIENT_ID: "browser-test-client",
    })
    server = started.server
    base = localBaseUrl(started.origin)
    browser = await chromium.launch({ headless: true, args: ["--disable-dev-shm-usage"] })
  },
  { timeout: 120_000 },
)
after(async () => {
  try {
    await browser?.close()
  } finally {
    await server?.close()
  }
  console.info(`Google popup evidence: ${output}`)
})

// Unsigned: the wallet reads the email before any proof, and a wrong email fails right there.
function fakeIdToken(email) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url")
  const header = { alg: "RS256", kid: "browser-test" }
  const payload = {
    aud: "browser-test-client",
    sub: "1",
    iss: "https://accounts.google.com",
    iat: 1,
    email,
    email_verified: true,
  }
  return `${part(header)}.${part(payload)}.signature`
}

const relayKeys = (page) =>
  page.evaluate(
    (prefix) => Object.keys(localStorage).filter((key) => key.startsWith(prefix)),
    RELAY_PREFIX,
  )

async function openClaimPrompt(context) {
  const page = await context.newPage()
  await page.goto(`${base.origin}/?demo=activity&flowFixture=success`, {
    waitUntil: "domcontentloaded",
  })
  // A cold dependency optimization can hold the first boot for tens of seconds.
  await page.locator(".ww-shell").waitFor({ state: "visible", timeout: 120_000 })
  const fragment = await page.evaluate(() =>
    import("/src/dev/demoFixtures.ts").then((module) => module.demoClaimFragments().email),
  )
  await page.goto(`${base.origin}/link#${fragment}`, { waitUntil: "domcontentloaded" })
  // The prompt opens before the escrow read; the lock the claim proves against lands with it.
  await page.getByText("Confirm friend@example.com").waitFor({ state: "visible", timeout: 60_000 })
  await page.getByRole("button", { name: "Claim with Google" }).waitFor({ state: "visible" })
  return page
}

test(
  "popup closure on Google is invisible under isolation; Cancel exits and a retry relays the callback",
  { timeout: 300_000 },
  async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 832 } })
    const report = {}
    await installCaptureGuard(context, base, report)
    // Registered after the guard, so it answers first: Google's chooser, or a redirect back to the
    // wallet callback carrying a token for another account.
    const google = { mode: "chooser", requests: [] }
    await context.route(GOOGLE_AUTH, async (route) => {
      const url = new URL(route.request().url())
      google.requests.push(Object.fromEntries(url.searchParams))
      const state = url.searchParams.get("state")
      const redirect = url.searchParams.get("redirect_uri")
      const callback = `${redirect}#id_token=${fakeIdToken(
        "someone-else@example.com",
      )}&state=${state}`
      const body =
        google.mode === "chooser"
          ? "<!doctype html><title>Google stand-in</title><p>Choose an account</p>"
          : `<!doctype html><title>Google stand-in</title><script>location.replace(${JSON.stringify(
              callback,
            )})</script>`
      await route.fulfill({ status: 200, contentType: "text/html", body })
    })
    const evidence = { headers: {}, steps: [] }
    try {
      const page = await openClaimPrompt(context)
      const home = await page.request.get(`${base.origin}/`)
      evidence.headers = {
        "cross-origin-opener-policy": home.headers()["cross-origin-opener-policy"],
        "cross-origin-embedder-policy": home.headers()["cross-origin-embedder-policy"],
      }
      assert.equal(evidence.headers["cross-origin-opener-policy"], "same-origin")
      assert.equal(evidence.headers["cross-origin-embedder-policy"], "require-corp")
      assert.equal(await page.evaluate(() => window.crossOriginIsolated), true)

      // Attempt 1: the popup sits on Google's chooser, then the user closes it.
      const firstPopup = context.waitForEvent("page")
      await page.getByRole("button", { name: "Claim with Google" }).click()
      const popup = await firstPopup
      await popup.waitForLoadState("load")
      assert.match(popup.url(), GOOGLE_AUTH)
      assert.equal(google.requests[0].redirect_uri, `${base.origin}/auth/google/callback`)
      assert.equal(google.requests[0].login_hint, "friend@example.com")
      assert.equal(await popup.evaluate(() => window.opener === null), true)
      const sheet = page.locator('dialog[aria-label="Claiming payment"]')
      await sheet.getByText("Signing in with Google").waitFor({ state: "visible" })
      await sheet.getByRole("button", { name: "Cancel" }).waitFor({ state: "visible" })
      assert.equal(await sheet.getByText("Don't close this screen").count(), 0)
      await page.screenshot({ path: path.join(output, "01-signing-in.png") })
      evidence.steps.push("sign-in sheet with Cancel while the popup is on Google")

      await popup.close()
      await page.waitForTimeout(2_000)
      // The detached handle reports nothing: the sheet stays until the user cancels.
      assert.equal(await sheet.getByText("Signing in with Google").isVisible(), true)
      await page.screenshot({ path: path.join(output, "02-popup-closed-sheet-remains.png") })
      evidence.steps.push("popup closed on Google: sheet remains (closure invisible to the opener)")

      await sheet.getByRole("button", { name: "Cancel" }).click()
      await page.getByRole("button", { name: "Claim with Google" }).waitFor({ state: "visible" })
      assert.equal(await sheet.count(), 0)
      assert.deepEqual(await relayKeys(page), [])
      await page.screenshot({ path: path.join(output, "03-cancelled-prompt-restored.png") })
      evidence.steps.push("Cancel restored the prompt and left no relay state")

      // Attempt 2: a fresh state; Google redirects back and the callback page relays the token.
      google.mode = "callback"
      const secondPopup = context.waitForEvent("page")
      await page.getByRole("button", { name: "Claim with Google" }).click()
      const retry = await secondPopup
      const closedItself = new Promise((resolve) => retry.once("close", () => resolve("closed")))
      assert.notEqual(google.requests[1].state, google.requests[0].state)
      // The token for another account reaches the wallet, which rejects it at the email check: proof
      // that the relay delivered under the deployed headers.
      await page.getByText("Email mismatch").waitFor({ state: "visible", timeout: 20_000 })
      assert.equal(
        await Promise.race([closedItself, page.waitForTimeout(5_000).then(() => "open")]),
        "closed",
      )
      // The token is gone the moment the wallet takes it. Cross-window localStorage is eventually
      // consistent in Chromium, so a last heartbeat can outlive the popup; the next attempt reaps it.
      const afterRelay = await relayKeys(page)
      assert.deepEqual(
        afterRelay.filter((key) => key.startsWith("obsidion-google-callback:")),
        [],
      )
      await page.screenshot({ path: path.join(output, "04-callback-relayed-email-mismatch.png") })
      evidence.steps.push(
        `replacement attempt: callback relayed, popup closed itself, relay left ${JSON.stringify(
          afterRelay,
        )}`,
      )

      // Attempt 3: a new attempt starts clean and Cancel still works after a completed relay.
      await page.keyboard.press("Escape")
      await page.getByRole("button", { name: "Claim with Google" }).waitFor({ state: "visible" })
      google.mode = "chooser"
      const thirdPopup = context.waitForEvent("page")
      await page.getByRole("button", { name: "Claim with Google" }).click()
      const third = await thirdPopup
      await third.waitForLoadState("load")
      assert.deepEqual(await relayKeys(page), [])
      await sheet.getByRole("button", { name: "Cancel" }).click()
      await page.getByRole("button", { name: "Claim with Google" }).waitFor({ state: "visible" })
      assert.deepEqual(await relayKeys(page), [])
      evidence.steps.push("third attempt started with reaped relay state and cancelled cleanly")
      assert.equal(google.requests.length, 3)
      assert.equal(new Set(google.requests.map((request) => request.state)).size, 3)
    } finally {
      evidence.report = {
        externalRequests: report.externalRequests,
        pageErrors: report.pageErrors,
        consoleErrors: report.consoleErrors,
        google,
      }
      await writeFile(path.join(output, "evidence.json"), JSON.stringify(evidence, null, 2))
      await context.close()
    }
  },
)
