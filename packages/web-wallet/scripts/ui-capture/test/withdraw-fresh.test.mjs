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

const recipient = "0x1234567890123456789012345678901234567890"
const viewports = [
  { width: 1280, height: 832 },
  { width: 900, height: 700 },
  { width: 390, height: 844 },
  { width: 320, height: 667 },
]

test(
  "fresh withdrawal opens destination, amount and review as separate sheet steps",
  {
    timeout: 180_000,
  },
  async () => {
    const output =
      process.env.UI_CAPTURE_WITHDRAW_FRESH_OUTPUT ??
      (await mkdtemp(path.join(tmpdir(), "withdraw-fresh-")))
    await mkdir(output, { recursive: true })
    const { server, origin } = await startCaptureServer(
      Number(process.env.UI_CAPTURE_WITHDRAW_FRESH_PORT ?? 5769),
    )
    const browser = await loadChromium(
      path.resolve(walletDir, "../.."),
      process.env.PLAYWRIGHT_BROWSERS_PATH,
    ).launch({ headless: true })
    const report = []
    try {
      // A cold Vite optimizer invalidates its first browser graph; measured cases use fresh contexts.
      const warmup = await browser.newContext({ serviceWorkers: "block" })
      const warmupGuard = {}
      try {
        await warmup.grantPermissions(["local-network-access"], { origin })
        await installCaptureGuard(warmup, localBaseUrl(origin), warmupGuard)
        const page = await warmup.newPage()
        await page.goto(`${origin}/withdraw?demo=activity&flowFixture=success`)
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
          await page.goto(`${origin}/withdraw?demo=activity&flowFixture=success`)
          const opener = page.getByRole("button", { name: /^Withdraw to a fresh address/ })
          await opener.click()
          const sheet = page.getByRole("dialog", { name: "Withdraw", exact: true })
          await expect(sheet).toBeVisible()
          assert.equal(await sheet.evaluate((node) => node.matches(":modal")), true)
          assert.equal(await page.locator(".ww-panel").count(), 1)
          assert.equal(
            await page.locator(".ww-panel__head").textContent(),
            "Select withdrawal method",
          )
          assert.equal(await sheet.locator(".ww-panel, .ww-panel__scroll").count(), 0)
          const dialog = await sheet.elementHandle()
          const address = sheet.getByPlaceholder("0x", { exact: true })
          const name = sheet.getByPlaceholder("e.g. Ghost in mempool", { exact: true })
          const amount = sheet.getByRole("textbox", { name: "Amount", exact: true })
          const next = sheet.getByRole("button", { name: "Continue", exact: true })
          await expect(address).toBeFocused()
          await expect(next).toBeDisabled()
          await expect(amount).toHaveCount(0)
          await expect(sheet.getByRole("button", { name: "Receive as", exact: true })).toHaveCount(
            0,
          )
          await expect(sheet.getByText("Gas for the address", { exact: true })).toHaveCount(0)
          await address.fill(recipient)
          await expect(next).toBeEnabled()
          await name.fill("Fresh test wallet")
          await settle(page)
          await page.screenshot({
            path: path.join(output, `${viewport.width}-address.png`),
            animations: "disabled",
          })
          await next.click()
          await expect(address).toHaveCount(0)
          await expect(name).toHaveCount(0)
          await expect(amount).toBeFocused()
          const review = sheet.getByRole("button", { name: "Review", exact: true })
          await expect(review).toBeDisabled()
          await amount.fill("20")
          await sheet.getByRole("button", { name: "$10", exact: true }).click()
          await sheet.getByRole("button", { name: "Receive as", exact: true }).click()
          await sheet.getByRole("option", { name: /^USDC/ }).click()
          await expect(review).toBeEnabled()
          await amount.scrollIntoViewIfNeeded()
          await settle(page)
          await page.screenshot({
            path: path.join(output, `${viewport.width}-amount.png`),
            animations: "disabled",
          })
          const scroller = sheet.locator(".ww-modal__body")
          await scroller.hover()
          await page.mouse.wheel(0, 10_000)
          await expect
            .poll(() =>
              scroller.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop),
            )
            .toBeLessThanOrEqual(1)
          const geometry = await sheet.evaluate((node) => {
            const rect = (element) => element.getBoundingClientRect().toJSON()
            const body = node.querySelector(".ww-modal__body")
            const rail = node.querySelector(".ww-scroll-rail")
            return {
              card: rect(node.querySelector(".ww-modal")),
              rail: rail && rect(rail),
              scrollTop: body.scrollTop,
              scrollRange: body.scrollHeight - body.clientHeight,
              overflow: node.scrollWidth - node.clientWidth,
            }
          })
          if (geometry.scrollRange > 20) {
            assert.ok(geometry.scrollTop > 20, "wheel reaches the amount form's actual bottom")
          }
          if (viewport.width === 320) assert.ok(geometry.scrollRange > 20)
          assert.ok(geometry.overflow <= 1, "no horizontal sheet overflow")
          assert.ok(
            geometry.card.x >= -1 && geometry.card.x + geometry.card.width <= viewport.width + 1,
          )
          assert.ok(
            geometry.card.y >= -1 && geometry.card.y + geometry.card.height <= viewport.height + 1,
          )
          if (geometry.rail) {
            assert.ok(geometry.rail.y > geometry.card.y, "rail clears the top corners")
            assert.ok(
              geometry.rail.y + geometry.rail.height < geometry.card.y + geometry.card.height,
              "rail clears the bottom corners",
            )
          }
          await review.click()
          await expect(
            sheet.getByRole("button", { name: "Withdraw privately", exact: true }),
          ).toBeVisible()
          assert.equal(
            await dialog.evaluate((node) => node.isConnected && node.matches(":modal")),
            true,
          )
          assert.equal(await page.locator("dialog[open]").count(), 1)
          assert.equal(await address.count(), 0)
          await expect(sheet.getByText(recipient, { exact: true })).toBeVisible()
          await expect(sheet.getByText("Fresh test wallet", { exact: true })).toBeVisible()
          await expect(sheet.getByText("USDC", { exact: true })).toBeVisible()
          await expect(sheet.getByText("$20 ≈ 20 USDC", { exact: true })).toBeVisible()
          await expect(sheet.getByText("$10 ≈ 0.004 ETH", { exact: true })).toBeVisible()
          await settle(page)
          await page.screenshot({
            path: path.join(output, `${viewport.width}-review.png`),
            animations: "disabled",
          })
          await sheet.getByRole("button", { name: "Back", exact: true }).click()
          await expect(address).toHaveCount(0)
          await expect(amount).toHaveValue("20")
          await expect(sheet.getByRole("button", { name: "Receive as", exact: true })).toHaveText(
            "USDC",
          )
          await expect(sheet.getByRole("button", { name: "$10", exact: true })).toHaveAttribute(
            "aria-pressed",
            "true",
          )
          await sheet.getByRole("button", { name: "Back", exact: true }).click()
          await expect(address).toHaveValue(recipient)
          await expect(name).toHaveValue("Fresh test wallet")
          await expect(amount).toHaveCount(0)
          await next.click()
          await expect(amount).toHaveValue("20")
          await expect(sheet.getByRole("button", { name: "Receive as", exact: true })).toHaveText(
            "USDC",
          )
          await expect(sheet.getByRole("button", { name: "$10", exact: true })).toHaveAttribute(
            "aria-pressed",
            "true",
          )
          await sheet.getByRole("button", { name: "Close", exact: true }).click()
          await expect(sheet).toHaveCount(0)
          await expect(page).toHaveURL(/\/withdraw(?:\?|$)/)
          await expect(opener).toBeFocused()
          await page.goto(`${origin}/withdraw/fresh?demo=activity&flowFixture=success`)
          await expect(sheet).toBeVisible()
          assert.equal(await page.locator(".ww-panel").count(), 1)
          await page.keyboard.press("Escape")
          await expect(sheet).toHaveCount(0)
          await expect(page).toHaveURL(/\/withdraw(?:\?|$)/)
          assert.deepEqual(verificationErrors(guard), [], JSON.stringify(guard))
          report.push({ viewport, geometry, guard, ok: true })
        } catch (error) {
          const page = context.pages()[0]
          if (page) {
            await page.screenshot({ path: path.join(output, `${viewport.width}-failure.png`) })
            await writeFile(
              path.join(output, `${viewport.width}-failure.txt`),
              await page.locator("body").innerText(),
            )
          }
          await writeFile(
            path.join(output, `${viewport.width}-guard.json`),
            JSON.stringify(guard, null, 2) + "\n",
          )
          throw error
        } finally {
          await context.close()
        }
      }
    } finally {
      await browser.close()
      await server.close()
      await writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2) + "\n")
      console.log(`Fresh withdrawal sheet evidence: ${output}`)
    }
  },
)
