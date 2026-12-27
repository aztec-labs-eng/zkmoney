import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "vite"
import { chromium } from "@playwright/test"
import { withCardRecoveryCleanup } from "./cardRecovery.cleanup.ts"

const walletDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
}

/** Builds the actual wallet runtime. The callback owns live RPC endpoints and fixture inputs. */
export async function openCardRecoveryBrowser({ nodeUrl, l1Url, gatewayUrl, headless = true }) {
  const outDir = await mkdtemp(path.join(tmpdir(), "card-browser-recovery-"))
  let server
  let context
  let page
  try {
    const html = path.join(outDir, "index.html")
    const fixtureEntry = path.relative(
      outDir,
      path.join(walletDir, "test/browser/cardRecovery.fixture.ts"),
    )
    await writeFile(html, `<script type="module" src="${fixtureEntry}"></script>`)
    // Reuse the app's WASM, SQLite runtime-asset and worker plugins. Do not copy their build logic.
    await build({
      root: outDir,
      configFile: path.join(walletDir, "vite.config.ts"),
      envFile: false,
      logLevel: "error",
      cacheDir: path.join(outDir, ".vite"),
      build: {
        outDir: path.join(outDir, "dist"),
        emptyOutDir: true,
        minify: false,
        rollupOptions: { input: html },
      },
    })
    const dist = path.join(outDir, "dist")
    const targets = new Map([
      ["/rpc/node", nodeUrl],
      ["/rpc/l1", l1Url],
    ])
    server = createServer(async (req, res) => {
      try {
        const incoming = new URL(req.url, "http://fixture.invalid")
        const route = incoming.pathname
        const card = gatewayUrl && route.startsWith("/card/")
        const target = card ? new URL(gatewayUrl) : targets.get(route)
        if (target) {
          if (card) {
            target.pathname = route
            target.search = incoming.search
          }
          if (card ? !["GET", "POST", "PUT"].includes(req.method) : req.method !== "POST")
            return res.writeHead(405, isolation).end()
          const chunks = []
          for await (const chunk of req) chunks.push(chunk)
          // Forward exact RPC bytes. No metadata, receipt, archive or state replacement occurs.
          const upstream = await fetch(target, {
            method: req.method,
            headers: {
              "content-type": "application/json",
              ...(card && req.headers.authorization
                ? { authorization: req.headers.authorization }
                : {}),
            },
            body: req.method === "GET" ? undefined : Buffer.concat(chunks),
          })
          res.writeHead(upstream.status, {
            ...isolation,
            "content-type": upstream.headers.get("content-type") ?? "application/json",
            ...(card ? { "cache-control": "no-store" } : {}),
          })
          return res.end(Buffer.from(await upstream.arrayBuffer()))
        }
        if (route === "/") {
          res.writeHead(200, { ...isolation, "content-type": "text/html" })
          return res.end(await readFile(path.join(dist, "index.html")))
        }
        const file = path.resolve(dist, "." + decodeURIComponent(route))
        if (!file.startsWith(dist + path.sep)) return res.writeHead(404, isolation).end()
        const type = {
          ".js": "text/javascript",
          ".wasm": "application/wasm",
          ".css": "text/css",
        }[path.extname(file)]
        res.writeHead(200, { ...isolation, "content-type": type ?? "application/octet-stream" })
        res.end(await readFile(file))
      } catch {
        if (!res.headersSent) res.writeHead(502, isolation)
        res.end()
      }
    })
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
    const start = async () => {
      context = await chromium.launchPersistentContext(path.join(outDir, "profile"), { headless })
      page = context.pages()[0] ?? (await context.newPage())
      page.setDefaultTimeout(120_000)
      await page.goto(`http://127.0.0.1:${server.address().port}`)
      await page.waitForFunction(() => Boolean(globalThis.__cardRecoveryFixture))
    }
    await start()
    return {
      get page() {
        return page
      },
      setGatewayUrl(url) {
        gatewayUrl = url
      },
      async restartBrowser() {
        await page.evaluate(() => globalThis.__cardRecoveryFixture.closeSendWallet())
        await context.close()
        await start()
      },
      adoptFundedAccount: () =>
        page.evaluate(() => globalThis.__cardRecoveryFixture.adoptFundedAccount()),
      closeSendWallet: () =>
        page.evaluate(() => globalThis.__cardRecoveryFixture.closeSendWallet()),
      openCommand: (input) =>
        page.evaluate((raw) => globalThis.__cardRecoveryFixture.openCommand(raw), input),
      checkCommand: () => page.evaluate(() => globalThis.__cardRecoveryFixture.checkCommand()),
      executeCommand: () => page.evaluate(() => globalThis.__cardRecoveryFixture.executeCommand()),
      checkMemoryStore: () =>
        page.evaluate(() => globalThis.__cardRecoveryFixture.checkMemoryStore()),
      checkDurableStore: (value) =>
        page.evaluate((input) => globalThis.__cardRecoveryFixture.checkDurableStore(input), value),
      configure: (input) =>
        page.evaluate((raw) => globalThis.__cardRecoveryFixture.configure(raw), input),
      startRead: () => page.evaluate(() => globalThis.__cardRecoveryFixture.startRead()),
      cancelRead: () => page.evaluate(() => globalThis.__cardRecoveryFixture.cancelRead()),
      finishRead: () => page.evaluate(() => globalThis.__cardRecoveryFixture.finishRead()),
      verifyAttempt: (hash) =>
        page.evaluate((value) => globalThis.__cardRecoveryFixture.verifyAttempt(value), hash),
      async close() {
        return withCardRecoveryCleanup(
          () => page.evaluate(() => globalThis.__cardRecoveryFixture.closeSendWallet()),
          [
            () => context.close(),
            () =>
              new Promise((resolve, reject) =>
                server.close((error) => (error ? reject(error) : resolve())),
              ),
            () => rm(outDir, { recursive: true, force: true }),
          ],
        )
      },
    }
  } catch (error) {
    return withCardRecoveryCleanup(() => {
      throw error
    }, [
      () => context?.close(),
      () =>
        server?.listening
          ? new Promise((resolve, reject) =>
              server.close((error) => (error ? reject(error) : resolve())),
            )
          : undefined,
      () => rm(outDir, { recursive: true, force: true }),
    ])
  }
}
