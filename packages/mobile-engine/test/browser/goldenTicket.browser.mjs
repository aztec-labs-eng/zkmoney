import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, describe, test } from "node:test"
import { chromium, webkit } from "@playwright/test"
import { build, preview } from "vite"

// The page's golden ticket prover in the engines the app's web views run: WebKit on iOS, with
// shared memory, and Chromium on Android, without it, so bb.js proves on one thread. BROWSERS picks
// them (`pnpm test:browser:webkit`); CI's image holds Chromium alone. bb.js downloads the
// reference string from its CDN, so the test needs the network.
const engines = { chromium, webkit }
const browsers = (process.env.BROWSERS ?? "chromium").split(",")
const pkg = new URL("../../", import.meta.url).pathname
const temp = mkdtempSync(join(tmpdir(), "golden-ticket-"))
const TIMEOUT = 300_000

// A witness nargo solves for the circuit (`packages/contracts/circuits/golden_ticket`), with the
// nullifier it returns: a paylink note of 5 tokens owned by 0x63, over a threshold of 3.
const ZERO = "0x0"
const INPUTS = {
  root: "0x092fc4f1b59f6218694dd24a3b8f9fd607c336526eca154709a7b7071887d5dd",
  threshold: "3000000000000000000",
  token: { inner: "0x7" },
  class_ids: ["0xb", "0xc"],
  owner: "0x63",
  note: {
    hash: "0x1",
    sender_hash: "0x2",
    data: "0x4563918244f4000000000000000000000000000000000000",
    refundable_until: ZERO,
    oidc_key_registry: { inner: ZERO },
    vkey_hash: "0x3",
    token_address: { inner: "0x7" },
  },
  randomness: "0xd",
  note_nonce: "0x11",
  witness: { leaf_index: ZERO, sibling_path: Array(42).fill(ZERO) },
  public_keys: {
    npk_m_hash: "0x14fbaeaeddaa69be81d404c684e78e9f1a786d225faf8de2ce97c92f67d89a26",
    ivpk_m: {
      inner: {
        x: "0xc044b05b6ca83b9c2dbae79cc1135155956a64e136819136e9947fe5e5866c",
        y: "0x1c1f0ca244c7cd46b682552bff8ae77dea40b966a71de076ec3b7678f2bdb151",
      },
    },
    ovpk_m_hash: "0x0e60ed663a4da5636e2e25a1f1f0c5b27c011c8eaed22bbe61e2a0fd875dd24b",
    tpk_m_hash: "0x082c6d164b0ba073c9dd911100248c8ecd80b03f82f38531856a3c16dadcbef0",
    mspk_m_hash: "0x14a5d4bde495b8c3a9ba4aed0d4870526e46fdff22d341a2f689ac5a50d10356",
    fbpk_m_hash: "0x0f124f07811eebfaaa6d31316a2cc5bf255fa118f720e8ff1f2fc0d4aa46d496",
  },
  class_id: "0xb",
}
const NULLIFIER = "0x1b993778919542a1e240182b32821ce37a179b61f71de0c4137429552dced311"
// The circuit's public inputs, as the account service rebuilds them: root, threshold, token, the
// two class ids and the owner, then the nullifier it returns.
const PUBLIC_INPUTS = [INPUTS.root, INPUTS.threshold, "0x7", "0xb", "0xc", "0x63", NULLIFIER]

let server
before(
  async () => {
    // Bundled by the page's own Vite config, so the prover loads its wasm as the page does.
    await build({
      configFile: join(pkg, "vite.config.ts"),
      root: join(pkg, "test/browser"),
      logLevel: "silent",
      build: {
        outDir: join(temp, "dist"),
        emptyOutDir: true,
        rollupOptions: { input: join(pkg, "test/browser/goldenTicket.html") },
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
    const pageErrors = []

    before(async () => {
      const engine = engines[name]
      assert.ok(engine, `BROWSERS names ${name}, which is not chromium or webkit`)
      context = await engine.launchPersistentContext(join(temp, `profile-${name}`), {
        headless: true,
      })
      page = await context.newPage()
      page.on("pageerror", (e) => pageErrors.push(e))
      const url = server.resolvedUrls.local[0]
      // Android's web view ignores the page's cross-origin isolation headers.
      const isolated = name === "webkit"
      if (!isolated) {
        await page.route(`${url}**`, async (route) => {
          const response = await route.fetch()
          const headers = { ...response.headers() }
          delete headers["cross-origin-opener-policy"]
          delete headers["cross-origin-embedder-policy"]
          await route.fulfill({ response, headers })
        })
      }
      await page.goto(`${url}goldenTicket.html`)
      await page.waitForFunction(() => "ticket" in window, undefined, { timeout: 60_000 })
      assert.equal(await page.evaluate(() => globalThis.crossOriginIsolated), isolated)
    })

    after(() => context?.close())

    test("proves a golden ticket that the account service's key verifies", async () => {
      // With the app's native prover, the last proof in flight lets the instance go, and the next
      // warm starts a fresh one. Without it, the proof runs on the instance the PXE's prover
      // shares, which stays.
      for (const [nativeProver, count, kept] of [
        [true, 2, false],
        [true, 1, false],
        [false, 1, true],
      ]) {
        const result = await page.evaluate(
          ([inputs, native, n]) => window.ticket.prove(inputs, native, n),
          [INPUTS, nativeProver, count],
        )
        const run = `native prover: ${nativeProver}, proofs: ${count}`
        for (const publicInputs of result.publicInputs) {
          assert.deepEqual(publicInputs.map(BigInt), PUBLIC_INPUTS.map(BigInt), run)
        }
        assert.deepEqual(result.verified, Array(count).fill(true), run)
        assert.deepEqual(result.held, { warm: true, kept }, run)
        // Each proof's own event, as the web sends it.
        const proofs = result.events.filter((e) => e.name === "golden_ticket_proof")
        assert.deepEqual(
          proofs.map((e) => e.props.status),
          Array(count).fill("ok"),
          run,
        )
      }
      assert.deepEqual(pageErrors, [])
    })
  })
}
