import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { startCaptureServer, walletDir } from "../server.mjs"
import {
  installCaptureGuard,
  loadChromium,
  localBaseUrl,
  verificationErrors,
} from "../capture-support.mjs"
import { settle } from "../plan.mjs"

const repo = path.resolve(walletDir, "../..")
const viewports = [
  { width: 1600, height: 1000 },
  { width: 1280, height: 832 },
  { width: 900, height: 700 },
  { width: 390, height: 844 },
  { width: 320, height: 667 },
]
const states = [
  ["draft", "demo=onboarding&registrationFixture=draft&nameFixture=available"],
  ["funding", "demo=empty&registrationFixture=free&identityFixture=pending"],
  ["claiming", "demo=empty&registrationFixture=swept&identityFixture=pending"],
  ["crediting", "demo=empty&registrationFixture=crediting&identityFixture=pending"],
  ["account", "demo=empty"],
]
const near = (a, b, label) => assert.ok(Math.abs(a - b) <= 1, `${label}: ${a} vs ${b}`)
const bounds = (page) =>
  page.locator(".ww-panel").evaluate((panel) => {
    const rect = (node) => node.getBoundingClientRect().toJSON()
    return {
      panel: rect(panel),
      inner: rect(panel.querySelector(".ww-panel__inner")),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }
  })

test(
  "Home states replace onboarding only after confirmation and share routed page widths",
  { timeout: 300_000 },
  async () => {
    const output =
      process.env.UI_CAPTURE_HOME_LAYOUT_OUTPUT ??
      (await mkdtemp(path.join(tmpdir(), "home-frame-")))
    await mkdir(output, { recursive: true })
    const { server, origin } = await startCaptureServer(
      Number(process.env.UI_CAPTURE_HOME_LAYOUT_PORT ?? 5788),
    )
    const browser = await loadChromium(repo, process.env.PLAYWRIGHT_BROWSERS_PATH).launch({
      headless: true,
    })
    const report = []
    try {
      // A cold Vite optimizer invalidates its first browser graph; measured cases use fresh contexts.
      const warmup = await browser.newContext({ serviceWorkers: "block" })
      const warmupGuard = {}
      try {
        await warmup.grantPermissions(["local-network-access"], { origin })
        await installCaptureGuard(warmup, localBaseUrl(origin), warmupGuard)
        const page = await warmup.newPage()
        await page.goto(`${origin}/activity?demo=empty&flowFixture=success`)
        await page.locator(".ww-panel").waitFor()
        await settle(page)
        const coldImport = (message) =>
          /504 \(Gateway Timeout\)|Failed to fetch dynamically imported module/.test(message)
        assert.deepEqual(
          warmupGuard.consoleErrors.filter((message) => !coldImport(message)),
          [],
        )
        assert.deepEqual(
          warmupGuard.pageErrors.filter((message) => !coldImport(message)),
          [],
        )
        assert.deepEqual(
          verificationErrors({ ...warmupGuard, consoleErrors: [], pageErrors: [] }),
          [],
        )
      } finally {
        await writeFile(
          path.join(output, "warmup.json"),
          JSON.stringify(warmupGuard, null, 2) + "\n",
        )
        await warmup.close()
      }
      for (const viewport of viewports) {
        let reference
        for (const [state, query] of [["reference", "demo=empty"], ...states]) {
          const context = await browser.newContext({
            viewport,
            reducedMotion: "reduce",
            serviceWorkers: "block",
          })
          const guard = {}
          try {
            await context.grantPermissions(["local-network-access"], { origin })
            await installCaptureGuard(context, localBaseUrl(origin), guard)
            const page = await context.newPage()
            page.setDefaultTimeout(20_000)
            await page.goto(
              `${origin}/${state === "reference" ? "activity" : ""}?${query}&flowFixture=success`,
            )
            await page
              .locator(state === "reference" ? ".ww-panel" : "[data-testid='home-page']")
              .waitFor()
            await page.waitForFunction(
              () => getComputedStyle(document.querySelector("#boot-splash")).display === "none",
            )
            await settle(page)
            await page.evaluate(() => document.fonts.ready)
            if (state === "account") await page.getByTestId("wallet-balance").waitFor()
            const geometry = await bounds(page)
            if (state === "reference") reference = geometry
            else {
              for (const part of ["panel", "inner"]) {
                near(
                  geometry[part].left,
                  reference[part].left,
                  `${state} ${part} left at ${viewport.width}`,
                )
                near(
                  geometry[part].width,
                  reference[part].width,
                  `${state} ${part} width at ${viewport.width}`,
                )
              }
              assert.ok(geometry.overflow <= 1, "no horizontal page overflow")
              const pending = state !== "account"
              assert.equal(await page.locator(".ww-home__account").count(), Number(!pending))
              assert.equal(await page.getByTestId("wallet-balance").count(), Number(!pending))
              if (["claiming", "crediting"].includes(state)) {
                assert.equal(await page.getByTestId("claiming-notice").count(), 1)
              }
              await page.screenshot({
                path: path.join(output, `${viewport.width}-${state}.png`),
                animations: "disabled",
              })
            }
            if (state === "crediting") {
              assert.equal(
                await page.evaluate(async () => {
                  const { openRegistration } = await import(
                    "/src/features/onboarding/openRegistration.ts"
                  )
                  return openRegistration()?.stage
                }),
                "crediting",
              )
              await page.reload()
              await page.getByTestId("claiming-notice").waitFor()
              assert.equal(
                await page.getByTestId("wallet-balance").count(),
                0,
                "reload during crediting still hides balance",
              )
              await page.evaluate(async () => {
                const { getPendingStore } = await import(
                  "/src/features/onboarding/webRegistration.ts?capture-original"
                )
                const record = getPendingStore().current()
                await getPendingStore().upsert(record.account, { phase: "confirmed" })
              })
              await page.getByTestId("activation-finishing").waitFor()
              assert.equal(
                await page.getByTestId("wallet-balance").count(),
                0,
                "closed record alone cannot expose balance",
              )
              await page.evaluate(async () => {
                const { runBootDetection } = await import(
                  "/src/features/onboarding/webRegistration.ts?capture-original"
                )
                const { getConfig } = await import("/src/config/env.ts")
                await runBootDetection(getConfig())
              })
              await page.getByTestId("wallet-balance").waitFor()
              assert.equal(await page.getByTestId("activation-home").count(), 0)
              assert.equal(await page.getByTestId("activation-finishing").count(), 0)
              assert.equal(await page.getByTestId("home-page").count(), 1)
              const completed = await bounds(page)
              near(completed.panel.width, geometry.panel.width, "handoff preserves panel width")
              near(completed.inner.width, geometry.inner.width, "handoff preserves content width")
              await page.screenshot({
                path: path.join(output, `${viewport.width}-completed.png`),
                animations: "disabled",
              })
            }
            assert.deepEqual(verificationErrors(guard), [], JSON.stringify(guard.consoleErrors))
            report.push({ viewport, state, geometry, ok: true })
          } finally {
            await context.close()
          }
        }
      }
    } finally {
      await browser.close()
      await server.close()
      await writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2) + "\n")
      console.log(`Home frame evidence: ${output}`)
    }
  },
)
