import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { extname, join, normalize } from "node:path"
import { after, before, describe, test } from "node:test"
import { chromium, webkit } from "@playwright/test"
import { build } from "vite"

// The page's thread probe in the engines the app's web views run: WebKit on iOS, Chromium on
// Android. BROWSERS picks them (`pnpm test:browser:webkit`); CI's image holds Chromium alone.
const engines = { chromium, webkit }
const browsers = (process.env.BROWSERS ?? "chromium").split(",")
const pkg = new URL("../../", import.meta.url).pathname
const temp = mkdtempSync(join(tmpdir(), "threads-"))
const dist = join(temp, "dist")
// threads.ts's THREADS_PROBE_MS, and the slack a refused probe gets past it.
const PROBE_MS = 5_000
const SLACK_MS = 2_000
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm" }

/**
 * How the server answers: with the headers that isolate the page or without, and the script of the
 * probe's own worker as a file, as a 404, or never, as Android's web view leaves it without the
 * app's service worker client.
 */
const serving = { isolate: true, leaf: "file" }

let server, origin
before(
  async () => {
    // Bundled by the page's own Vite config, so the probe's workers load as the page's do.
    await build({
      configFile: join(pkg, "vite.config.ts"),
      root: join(pkg, "test/browser"),
      logLevel: "silent",
      build: {
        outDir: dist,
        emptyOutDir: true,
        rollupOptions: { input: join(pkg, "test/browser/threads.html") },
      },
    })
    server = createServer((request, response) => {
      const path = normalize(new URL(request.url, "http://x").pathname)
      if (path.includes("threadsProbeLeaf") && serving.leaf !== "file") {
        if (serving.leaf === "missing") response.writeHead(404).end()
        return
      }
      let body
      try {
        body = readFileSync(join(dist, path))
      } catch {
        return response.writeHead(404).end()
      }
      response.writeHead(200, {
        "Content-Type": TYPES[extname(path)] ?? "application/octet-stream",
        ...(serving.isolate && {
          "Cross-Origin-Opener-Policy": "same-origin",
          "Cross-Origin-Embedder-Policy": "require-corp",
        }),
      })
      response.end(body)
    })
    await new Promise((listening) => server.listen(0, "127.0.0.1", listening))
    origin = `http://127.0.0.1:${server.address().port}`
  },
  { timeout: 600_000 },
)

after(async () => {
  server?.closeAllConnections()
  await new Promise((closed) => server?.close(closed))
  rmSync(temp, { recursive: true, force: true })
})

for (const name of browsers) {
  describe(name, { timeout: 120_000 }, () => {
    let browser
    before(async () => {
      const engine = engines[name]
      assert.ok(engine, `BROWSERS names ${name}, which is not chromium or webkit`)
      browser = await engine.launch({ headless: true })
    })
    after(() => browser?.close())

    /** The probe's answer, and how long it took, with the server answering as `answers` says. */
    async function probe(answers) {
      Object.assign(serving, { isolate: true, leaf: "file" }, answers)
      const context = await browser.newContext()
      try {
        const page = await context.newPage()
        await page.goto(`${origin}/threads.html`)
        await page.waitForFunction(() => "threadsLoad" in window, undefined, { timeout: 60_000 })
        return await page.evaluate(async () => {
          const started = performance.now()
          const loaded = await window.threadsLoad()
          return { loaded, isolated: crossOriginIsolated, ms: performance.now() - started }
        })
      } finally {
        await context.close()
      }
    }

    test("an isolated page's workers start workers of their own, so bb.js gets its threads", async () => {
      const { loaded, isolated } = await probe({})
      assert.deepEqual({ loaded, isolated }, { loaded: true, isolated: true })
    })

    for (const [leaf, words] of [
      ["missing", "is missing"],
      ["never", "never arrives"],
    ])
      test(`a worker's worker whose script ${words} gives bb.js one thread, and does not hang`, async () => {
        const { loaded, isolated, ms } = await probe({ leaf })
        assert.deepEqual({ loaded, isolated }, { loaded: false, isolated: true })
        assert.ok(ms < PROBE_MS + SLACK_MS, `the probe took ${Math.round(ms)} ms`)
      })

    test("a page without shared memory gives bb.js one thread", async () => {
      const { loaded, isolated } = await probe({ isolate: false })
      assert.deepEqual({ loaded, isolated }, { loaded: false, isolated: false })
    })
  })
}
