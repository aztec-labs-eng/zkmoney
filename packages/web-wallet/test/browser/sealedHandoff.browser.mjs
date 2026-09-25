// The sealed hand-off across two same-site origins, in a real browser: the campaign sets the key
// cookie on the shared domain and opens the wallet with the ciphertext in the fragment; the wallet's
// own fragment.ts strips it, reads and clears the cookie, checks the referrer and opens the material.
// WebKit is the reason this exists. Pages are fulfilled in-process: no DNS, no network, no wallet
// boot. Needs `pnpm build:passkey-web` and Playwright's browsers (`playwright install chromium webkit`).
// Run: pnpm --filter @obsidion/web-wallet test:sealed-handoff-browser
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { after, before, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { chromium, webkit } from "@playwright/test"
import { build } from "vite"

const LAUNCH = "https://launch.zkmoney.test"
const WALLET = "https://wallet.zkmoney.test"
const EVIL = "https://evil.zkmoney.test"
const RP = "zkmoney.test"
const HONEST = `0x${"11".repeat(32)}`
// A valid field element, so only the referrer check can refuse it.
const FORGED = `0x${"22".repeat(32)}`
const ENGINES = { chromium, webkit }
const selected = (process.env.SEALED_HANDOFF_BROWSERS ?? "chromium,webkit").split(",")

async function bundle(entry, name) {
  const [out] = await build({
    configFile: false,
    logLevel: "silent",
    build: { write: false, minify: false, lib: { entry, formats: ["iife"], name } },
  })
  return out.output[0].code
}

const message = (first) => ({
  v: 1,
  type: "handoff-material",
  nonce: "browser-1",
  derivedAt: Date.now(),
  rpId: RP,
  credentialId: "AbCdEfGhIjKlMnOpQrStUv",
  pubkeyHex: "ab".repeat(64),
  candidates: { first },
})

let pages
before(
  async () => {
    const sealed = await bundle(
      createRequire(import.meta.url).resolve("@obsidion/passkey-web"),
      "Sealed",
    )
    const wallet = await bundle(
      fileURLToPath(new URL("../../src/bridge/fragment.ts", import.meta.url)),
      "Wallet",
    )
    // What walletHandoff.ts does on the tap: the key on the shared domain, the ciphertext in the link.
    const opener = (
      first,
      target = "_blank",
      features = "noopener",
    ) => `<!doctype html><script>${sealed}</script>
    <button id=go>go</button><script>
    window.ready = Sealed.sealHandoff(${JSON.stringify(message(first))}).then((s) => (window.s = s))
    go.onclick = () => {
      document.cookie = Sealed.handoffCookie(s.key, Sealed.sharedCookieDomain(location.hostname, "wallet.zkmoney.test"), true)
      window.open("${WALLET}/claim/alice?entry=passkey#h=" + s.sealed, ${JSON.stringify(
      target,
    )}, ${JSON.stringify(features)})
    }</script>`
    pages = {
      campaign: opener(HONEST),
      noReferrer: opener(HONEST, "_blank", "noopener,noreferrer"),
      evil: opener(FORGED),
      wallet: `<!doctype html><body><script>${wallet}</script><script>
      const sealed = Wallet.takeHandoffFragment()
      window.result = (async () => {
        let held = null
        const ok = await Wallet.receiveHandoffFragment(sealed, { campaignUrl: "${LAUNCH}", rpId: "${RP}" },
          document, (m) => void (held = m))
        return { sealed: !!sealed, url: location.href, ok, candidate: held?.candidates.first ?? null, cookie: document.cookie }
      })()</script>`,
    }
  },
  { timeout: 120_000 },
)

for (const name of selected) {
  describe(name, () => {
    let browser
    before(async () => {
      browser = await ENGINES[name].launch()
    })
    after(() => browser?.close())

    /** The wallet tab `page`'s click opens, as it reads its hand-off, and every URL the context requested. */
    async function handOff(origin, page = "campaign") {
      const context = await browser.newContext()
      const requested = []
      await context.route("**/*", (route) => {
        const url = route.request().url()
        requested.push(url)
        if (url.startsWith(WALLET)) {
          return route.fulfill({
            contentType: "text/html",
            headers: {
              "cross-origin-opener-policy": "same-origin",
              "cross-origin-embedder-policy": "require-corp",
            },
            body: pages.wallet,
          })
        }
        return url.startsWith(origin)
          ? route.fulfill({ contentType: "text/html", body: pages[page] })
          : route.abort()
      })
      const opener = await context.newPage()
      await opener.goto(`${origin}/done`)
      await opener.evaluate(() => window.ready)
      const opened = context.waitForEvent("page")
      await opener.click("#go")
      const tab = await opened
      await tab.waitForLoadState()
      const result = await tab.evaluate(() => window.result)
      const openerCookie = await opener.evaluate(() => document.cookie)
      await context.close()
      return { ...result, requested, openerCookie }
    }

    test("the campaign's tab hands the material over and nothing is left behind", async () => {
      const r = await handOff(LAUNCH)
      assert.equal(r.ok, true)
      assert.equal(r.candidate, HONEST)
      assert.equal(r.url, `${WALLET}/claim/alice?entry=passkey`)
      assert.equal(r.cookie, "")
      assert.equal(r.openerCookie, "")
      assert.ok(!r.requested.some((u) => u.includes("#")), "the fragment reached a server")
    })

    test("a tab another host on the domain opened is refused, and its cookie cleared", async () => {
      const r = await handOff(EVIL, "evil")
      assert.equal(r.sealed, true)
      assert.equal(r.ok, false)
      assert.equal(r.candidate, null)
      assert.equal(r.cookie, "")
    })

    test("a tab opened without a referrer is refused", async () => {
      const r = await handOff(LAUNCH, "noReferrer")
      assert.equal(r.ok, false)
      assert.equal(r.cookie, "")
    })
  })
}
