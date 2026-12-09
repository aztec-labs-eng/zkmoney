import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, describe, test } from "node:test"
import { chromium, webkit } from "@playwright/test"
import { build, preview } from "vite"

// The page's two stores in the engines the app's web views run: WebKit on iOS, Chromium on Android.
// BROWSERS picks them (`pnpm test:browser:webkit`); CI's image holds Chromium alone. Each browser has
// a persistent profile, as a web view has: an ephemeral WebKit context refuses OPFS.
const engines = { chromium, webkit }
const browsers = (process.env.BROWSERS ?? "chromium").split(",")
const pkg = new URL("../../", import.meta.url).pathname
const temp = mkdtempSync(join(tmpdir(), "page-stores-"))
const ROLLUP = "0x00000000000000000000000000000000000000aa"
const KEY = "07".repeat(32)
const OTHER_KEY = "09".repeat(32)
const MARKER = "zkm-plaintext-marker-0123456789"
// How each store's pool directory starts, under front-core's names.
const POOL = { pxe: "pxe-", wallet: "wallet_" }
const TIMEOUT = 120_000

let server
before(
  async () => {
    // Bundled by the page's own Vite config, so the stores load sqlite as the page does.
    await build({
      configFile: join(pkg, "vite.config.ts"),
      root: join(pkg, "test/browser"),
      logLevel: "silent",
      build: {
        outDir: join(temp, "dist"),
        emptyOutDir: true,
        rollupOptions: { input: join(pkg, "test/browser/pageStores.html") },
      },
    })
    server = await preview({
      configFile: join(pkg, "vite.config.ts"),
      root: join(pkg, "test/browser"),
      logLevel: "silent",
      build: { outDir: join(temp, "dist") },
      preview: { host: "127.0.0.1", port: 0, strictPort: false },
    })
  },
  { timeout: 600_000 },
)

after(async () => {
  await server?.close()
  rmSync(temp, { recursive: true, force: true })
})

for (const name of browsers) {
  describe(name, { timeout: TIMEOUT }, () => {
    let context, page
    const call = (method, ...args) =>
      page.evaluate(([method, args]) => window.stores[method](...args), [method, args])

    before(async () => {
      const engine = engines[name]
      assert.ok(engine, `BROWSERS names ${name}, which is not chromium or webkit`)
      context = await engine.launchPersistentContext(join(temp, `profile-${name}`), {
        headless: true,
      })
      page = await context.newPage()
      const pageErrors = []
      page.on("pageerror", (e) => pageErrors.push(e))
      await page.goto(`${server.resolvedUrls.local[0]}pageStores.html`)
      await page.waitForFunction(() => "stores" in window, undefined, { timeout: 60_000 })
      assert.deepEqual(pageErrors, [])
    })

    after(() => context?.close())

    test("keeps both stores as ciphertext on disk, and only a store with no key in the clear", async () => {
      for (const { keys, plaintext } of [
        { keys: { pxe: KEY, wallet: KEY }, plaintext: [] },
        { keys: { pxe: null, wallet: null }, plaintext: ["pxe", "wallet"] },
      ]) {
        await call("clear")
        await call("write", ROLLUP, keys, MARKER)
        const files = await call("files", MARKER)
        const holding = (store) =>
          files.filter((f) => f.path.startsWith(`/.aztec-kv-${POOL[store]}`) && f.size > 0)
        for (const store of ["pxe", "wallet"]) {
          assert.ok(holding(store).length > 0, `the ${store} store wrote no file`)
          assert.equal(
            holding(store).some((f) => f.marker),
            plaintext.includes(store),
            `the ${store} store's files ${plaintext.includes(store) ? "lack" : "hold"} the marker`,
          )
        }
      }
    })

    test("fails to open a store with a typed error under a key that cannot read it", async () => {
      await call("clear")
      await call("write", ROLLUP, { pxe: KEY, wallet: KEY }, MARKER)
      for (const key of [OTHER_KEY, null])
        assert.equal(
          await call("openPxeFailure", ROLLUP, key),
          "SqliteEncryptionError:decrypt_failed",
        )
      await call("clear")
      await call("write", ROLLUP, { pxe: null, wallet: null }, MARKER)
      assert.equal(
        await call("openPxeFailure", ROLLUP, KEY),
        "SqliteEncryptionError:decrypt_failed",
      )
    })

    test("deletes both stores and opens them empty when either does not open with the key", async () => {
      for (const { name, keys } of [
        { name: "another phone's key", keys: { pxe: OTHER_KEY, wallet: OTHER_KEY } },
        { name: "a build before encryption", keys: { pxe: null, wallet: null } },
        { name: "only the wallet's store unreadable", keys: { pxe: KEY, wallet: OTHER_KEY } },
        { name: "only the PXE's store unreadable", keys: { pxe: null, wallet: KEY } },
      ]) {
        await call("clear")
        await call("write", ROLLUP, keys, MARKER)
        assert.deepEqual(await call("read", ROLLUP, KEY), { pxe: null, wallet: null }, name)
        // The page writes on under the key it has now, and the stores read back after a relaunch.
        await call("write", ROLLUP, { pxe: KEY, wallet: KEY }, "after")
        assert.deepEqual(await call("read", ROLLUP, KEY), { pxe: "after0", wallet: "after0" }, name)
      }
    })

    test("a sign-out forgets the key before it deletes, and fails only when the data stays readable", async () => {
      for (const { name, holdOpen, forgetFails, rejected } of [
        { name: "both done", holdOpen: false, forgetFails: false, rejected: false },
        { name: "the delete failed", holdOpen: true, forgetFails: false, rejected: false },
        { name: "the forget failed", holdOpen: false, forgetFails: true, rejected: false },
        { name: "both failed", holdOpen: true, forgetFails: true, rejected: true },
      ]) {
        await call("clear")
        await call("write", ROLLUP, { pxe: KEY, wallet: KEY }, MARKER)
        const out = await call("removePageData", ROLLUP, KEY, holdOpen, forgetFails)
        assert.deepEqual(
          { rejected: out.rejected, keyFirst: out.filesAtForget > 0, left: out.files > 0 },
          { rejected, keyFirst: true, left: holdOpen },
          name,
        )
        // What the delete left opens under no other key, so the next boot deletes it.
        if (holdOpen && !forgetFails)
          assert.deepEqual(await call("read", ROLLUP, OTHER_KEY), { pxe: null, wallet: null }, name)
      }
    })
  })
}
