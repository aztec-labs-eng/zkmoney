import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { expect } from "@playwright/test"
import { startCaptureServer, walletDir } from "../server.mjs"
import {
  installCaptureGuard,
  loadChromium,
  localBaseUrl,
  verificationErrors,
} from "../capture-support.mjs"
import { settle } from "../plan.mjs"

test(
  "paylink entry keeps Payments mounted for returning and first-time senders",
  {
    timeout: 180_000,
  },
  async () => {
    const output =
      process.env.UI_CAPTURE_PAYLINK_OPEN_OUTPUT ??
      (await mkdtemp(path.join(tmpdir(), "paylink-open-")))
    await mkdir(output, { recursive: true })
    const { server, origin } = await startCaptureServer(
      Number(process.env.UI_CAPTURE_PAYLINK_OPEN_PORT ?? 5769),
      {
        plugins: [
          {
            name: "paylink-open-offer-fixture",
            enforce: "pre",
            resolveId(source, importer) {
              if (
                importer?.endsWith("/features/paylink/NewLinkScreen.tsx") &&
                source === "./goldenTicketOffer"
              )
                return "\0paylink-open-offer"
            },
            load(id) {
              if (id === "\0paylink-open-offer")
                return "export const useGoldenTicketOffer = () => ({ offer: null, failed: false, retry() {} })"
            },
          },
        ],
      },
    )
    const browser = await loadChromium(
      path.resolve(walletDir, "../.."),
      process.env.PLAYWRIGHT_BROWSERS_PATH,
    ).launch({ headless: true })
    const report = []
    try {
      for (const viewport of [
        { width: 1280, height: 832 },
        { width: 390, height: 844 },
      ]) {
        for (const [firstUse, available] of [
          [false, true],
          [true, true],
          [true, false],
        ]) {
          const context = await browser.newContext({ viewport, serviceWorkers: "block" })
          const guard = {}
          try {
            await context.addInitScript((hidden) => {
              if (location.hostname === "127.0.0.1" && hidden)
                localStorage.setItem("webwallet.hide-paylink-info", "true")
            }, !firstUse)
            await context.grantPermissions(["local-network-access"], { origin })
            await installCaptureGuard(context, localBaseUrl(origin), guard)
            const page = await context.newPage()
            await page.goto(
              `${origin}/payments?demo=activity&flowFixture=${
                available ? "success" : "no-voucher"
              }`,
            )
            await page.locator(".ww-panel").waitFor()
            await page.waitForFunction(
              () => getComputedStyle(document.querySelector("#boot-splash")).display === "none",
            )
            await settle(page)
            const panel = await page.locator(".ww-panel").elementHandle()
            const send = page.getByRole("button", { name: /^Send via Paylink/ })
            await expect(send.locator(".zkm-type-caption")).toHaveText(
              available
                ? "Pay anyone, no account needed. They claim to zk.money or any ETH address."
                : "Pay anyone via paylink. They'll need a zk.money account to claim.",
            )
            await page.evaluate(() => {
              const panel = document.querySelector(".ww-panel")
              window.paylinkOpenFrames = []
              window.recordPaylinkOpen = true
              const sample = () => {
                window.paylinkOpenFrames.push({
                  panelConnected: panel.isConnected,
                  panels: document.querySelectorAll(".ww-panel").length,
                  loading: document.body.innerText.includes("Loading zk.money"),
                })
                if (window.recordPaylinkOpen) requestAnimationFrame(sample)
              }
              requestAnimationFrame(sample)
            })
            await send.click()
            if (firstUse) {
              const intro = page.getByRole("dialog", {
                name: "Send funds via paylink",
                exact: true,
              })
              await expect(intro).toBeVisible()
              await expect(intro.locator(".ww-paylink-info__lead")).toContainText(
                available
                  ? "no zk.money account needed"
                  : "They'll need a zk.money account to claim.",
              )
              await expect(intro.getByRole("checkbox")).toBeChecked()
              await intro.getByRole("button", { name: "Got it!", exact: true }).click()
            }
            const sheet = page.getByRole("dialog", { name: "Send via paylink", exact: true })
            await expect(sheet).toBeVisible()
            await expect(sheet.getByRole("textbox", { name: "Amount", exact: true })).toBeFocused()
            const frames = await page.evaluate(() => {
              window.recordPaylinkOpen = false
              return window.paylinkOpenFrames
            })
            assert.ok(frames.length > 0)
            assert.ok(
              frames.every((frame) => frame.panelConnected && frame.panels === 1 && !frame.loading),
              JSON.stringify(frames),
            )
            assert.equal(await panel.evaluate((node) => node.isConnected), true)
            await sheet.getByRole("textbox", { name: "Amount", exact: true }).fill("20")
            await sheet.getByRole("button", { name: "Next", exact: true }).click()
            await sheet.getByRole("button", { name: "Confirm", exact: true }).click()
            await expect(
              sheet.getByRole("button", { name: "Create paylink", exact: true }),
            ).toBeEnabled()
            await expect(
              sheet.getByText(available ? "No account needed" : "Needs a zk.money account", {
                exact: true,
              }),
            ).toBeVisible()
            await page.screenshot({
              path: path.join(
                output,
                `${viewport.width}-${firstUse ? "intro" : "returning"}-${available}.png`,
              ),
              animations: "disabled",
            })
            await sheet.getByRole("button", { name: "Close", exact: true }).click()
            await expect(sheet).toHaveCount(0)
            await expect(page).toHaveURL(/\/payments(?:\?|$)/)
            assert.equal(await panel.evaluate((node) => node.isConnected), true)
            await expect(send).toBeFocused()
            assert.deepEqual(verificationErrors(guard), [], JSON.stringify(guard))
            report.push({ viewport, firstUse, available, frames, guard, ok: true })
          } finally {
            await context.close()
          }
        }
      }
    } finally {
      await browser.close()
      await server.close()
      await writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2) + "\n")
    }
  },
)
