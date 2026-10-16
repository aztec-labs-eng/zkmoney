import assert from "node:assert/strict"
import { test } from "node:test"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { createServer } from "vite"
import { chromium } from "@playwright/test"

const walletDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const verify = path.join(walletDir, "src/features/onboarding/VerifyPastUserModal.tsx")
const fixture = path.join(walletDir, "test/browser/verifySheets.fixture.tsx")
const hooks = `
import { useSyncExternalStore } from "react"
const listeners = new Set()
let open = true
export const setVerifyOpen = value => { open = value; listeners.forEach(fn => fn()) }
export const useVerifyOpen = () => useSyncExternalStore(fn => { listeners.add(fn); return () => listeners.delete(fn) }, () => open)
export const usePastUserCheck = () => ({
  state: { step: new URLSearchParams(location.search).get("step") ?? "connect" },
  reset() {}, check() {},
})
`
const stubs = {
  hooks,
  contexts: "export const useAccountContext = () => ({}); export const useAztecContext = () => ({})",
  wallet: "export const useL1Wallet = () => ({ account: null, connect() {}, disconnect() {} })",
  prover: "export const lookupPastUser = async () => true",
  choose: "export const chooseOwnName = async () => {}",
  analytics: "export const fireOnboardingEvent = () => {}",
  format: "export const shortAddr = value => value",
}

const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) <= 1, `${label}: ${actual}, expected ${expected}`)

test("verification sheets keep fixed chrome, bounded art and reachable actions across sizes and states", { timeout: 180_000 }, async () => {
  const server = await createServer({
    root: walletDir, envDir: false, logLevel: "error",
    cacheDir: path.join(walletDir, "node_modules/.vite-verify-sheets"),
    optimizeDeps: { entries: ["test/browser/verifySheets.fixture.tsx"] },
    server: { host: "127.0.0.1", port: 0 },
    plugins: [{
      name: "verify-sheet-fixture", enforce: "pre",
      resolveId(source, importer) {
        const owner = importer?.split("?")[0]
        let stub
        if (owner === fixture && source.endsWith("/usePastUserCheck")) stub = "hooks"
        if (owner === verify) stub = {
          "@obsidion/front-core": "contexts",
          "./usePastUserCheck": "hooks",
          "../deposit/l1Wallet": "wallet",
          "./pastUserProver": "prover",
          "./chooseOwnName": "choose",
          "../../lib/analytics": "analytics",
          "../../ui/format": "format",
        }[source]
        return stub ? `\0verify-sheet:${stub}` : null
      },
      load(id) { if (id.startsWith("\0verify-sheet:")) return stubs[id.slice("\0verify-sheet:".length)] },
      configureServer(vite) {
        vite.middlewares.use(async (req, res, next) => {
          if (new URL(req.url, "http://localhost").pathname !== "/") return next()
          res.setHeader("Content-Type", "text/html")
          res.end(await vite.transformIndexHtml("/", '<div id="root"></div><script type="module" src="/test/browser/verifySheets.fixture.tsx"></script>'))
        })
      },
    }],
  })
  let browser
  try {
    await server.listen()
    browser = await chromium.launch({ headless: true })
    const origin = server.resolvedUrls.local[0]
    for (const viewport of [{ width: 1280, height: 832 }, { width: 712, height: 700 }, { width: 390, height: 667 }, { width: 1280, height: 480 }]) {
      for (const step of ["connect", "confirmed", "check", "not_found", "claimed"]) {
        const context = await browser.newContext({ viewport, reducedMotion: "reduce" })
        const page = await context.newPage()
        page.setDefaultTimeout(15_000)
        const errors = []
        page.on("pageerror", error => errors.push(error.message))
        await page.route("**/*", route => route.request().url().startsWith(origin) ? route.continue() : route.abort())
        await page.goto(`${origin}?step=${step}`)
        const card = page.locator("dialog:modal > .ww-verify")
        await card.waitFor()
        await card.evaluate(node => Promise.all(node.getAnimations({ subtree: true })
          .filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))))
        if (step === "connect") await page.getByRole("textbox").fill("0x0000000000000000000000000000000000000001")
        if (step === "connect") await page.getByTestId("past-user-sign").waitFor()
        const initial = await card.evaluate(node => {
          const r = element => element?.getBoundingClientRect().toJSON() ?? null
          const body = node.querySelector(".ww-modal__body")
          const close = node.querySelector('button[aria-label="Close"]')
          const privacy = node.querySelector(".ww-verify__privacy")
          return {
            card: r(node), body: r(body), close: r(close), privacy: r(privacy),
            art: r(node.querySelector(".ww-verify__art")), badge: r(node.querySelector(".ww-verify__badge")),
            closeScrolls: close ? body.contains(close) : false,
            privacyScrolls: privacy ? body.contains(privacy) : false,
            privacyColor: privacy ? getComputedStyle(privacy).backgroundColor : null,
            scrollWidth: document.documentElement.scrollWidth,
          }
        })
        const label = `${viewport.width}x${viewport.height}/${step}`
        assert.ok(initial.card.top >= 0 && initial.card.bottom <= viewport.height + 1, `${label}: card stays on screen`)
        assert.ok(initial.scrollWidth <= viewport.width, `${label}: no horizontal overflow`)
        assert.ok(initial.body.bottom <= initial.card.bottom - 23, `${label}: scroll body clears bottom corners`)
        if (initial.art) {
          near(initial.art.width, 239, `${label}: art width`)
          near(initial.art.height, 168, `${label}: art height`)
          assert.ok(initial.art.left >= initial.body.left && initial.art.right <= initial.body.right, `${label}: art stays inside body`)
        }
        if (initial.badge) { near(initial.badge.width, 141, `${label}: badge width`); near(initial.badge.height, 141, `${label}: badge height`) }
        if (initial.privacy) {
          assert.equal(initial.privacyScrolls, false, `${label}: privacy is fixed chrome`)
          assert.equal(initial.privacyColor, "rgb(41, 49, 45)", `${label}: privacy banner background`)
          assert.ok(initial.body.top >= initial.privacy.bottom, `${label}: body starts below banner`)
        }
        if (initial.close) {
          assert.equal(initial.closeScrolls, false, `${label}: Close is fixed chrome`)
          assert.ok(initial.close.left > initial.card.left + initial.card.width / 2, `${label}: Close is on the right`)
          assert.ok(initial.close.top >= initial.card.top && initial.close.bottom <= initial.body.top + 40, `${label}: Close is at the top`)
        }
        const body = card.locator(".ww-modal__body")
        await body.evaluate(node => { node.scrollTop = node.scrollHeight })
        await page.evaluate(() => new Promise(requestAnimationFrame))
        const last = body.locator("button").last()
        if (await last.count()) {
          await last.scrollIntoViewIfNeeded()
          if (!(await last.isDisabled())) await last.click({ trial: true })
          const [lastBox, bodyBox] = [await last.boundingBox(), await body.boundingBox()]
          assert.ok(lastBox.y >= bodyBox.y - 1 && lastBox.y + lastBox.height <= bodyBox.y + bodyBox.height + 1, `${label}: final action is reachable`)
        }
        const close = card.getByRole("button", { name: "Close", exact: true })
        if (initial.close) {
          const end = await close.boundingBox()
          near(end.x, initial.close.x, `${label}: Close x stays fixed`)
          near(end.y, initial.close.y, `${label}: Close y stays fixed`)
          await close.click()
          await card.waitFor({ state: "detached" })
        }
        assert.deepEqual(errors, [], `${label}: browser errors`)
        await context.close()
      }
    }
  } finally {
    await browser?.close()
    await server.close()
  }
})
