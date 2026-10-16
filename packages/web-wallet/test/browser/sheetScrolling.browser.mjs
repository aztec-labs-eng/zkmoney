import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { startCaptureServer } from "../../scripts/ui-capture/server.mjs"
import { chromium } from "@playwright/test"
import {
  installCaptureGuard,
  localBaseUrl,
  verificationErrors,
} from "../../scripts/ui-capture/capture-support.mjs"

const walletDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const output =
  process.env.SHEET_SCROLL_OUTPUT ??
  path.resolve(walletDir, `../../.context/sheet-scroll-${Date.now()}`)
const addresses = path.join(walletDir, "src/ui/ContractAddressesModal.tsx")
const config = path.join(walletDir, "src/dev/ConfigProfileModal.tsx")
const contexts = `
const address = "0x" + "aa".repeat(20)
const field = "0x" + "aa".repeat(32)
export const useContractServiceContext = () => ({ contractService: {
  getOxideClient: () => ({ initialize: async () => {}, getCurrentTuple: () => ({ portal: address, token: address, l2Token: field }) }),
  getContractAddress: async () => field,
}})
export const useAztecContext = () => ({ obsidionWallet: { node: { getNodeInfo: async () => ({
  protocolContractAddresses: { feeJuice: field },
  l1ContractAddresses: Object.fromEntries(["rollupAddress", "registryAddress", "inboxAddress", "outboxAddress", "feeJuiceAddress", "feeJuicePortalAddress"].map(key => [key, address])),
}) } } })
`

async function geometry(dialog) {
  return dialog.evaluate((dialog) => {
    const body = dialog.querySelector(".ww-modal__body")
    const card = body.closest(".ww-modal")
    const rail = card.querySelector(".ww-scroll-rail")
    const thumb = rail?.firstElementChild
    const rect = (el) => el?.getBoundingClientRect().toJSON()
    return {
      body: rect(body),
      card: rect(card),
      rail: rect(rail),
      thumb: rect(thumb),
      scrollTop: body.scrollTop,
      max: body.scrollHeight - body.clientHeight,
      nested: [...body.querySelectorAll("*")]
        .filter(
          (el) =>
            !el.matches("textarea, input, select") &&
            /auto|scroll/.test(getComputedStyle(el).overflowY),
        )
        .map((el) => el.className),
    }
  })
}

async function gesture(page, dialog, touch, end) {
  const body = dialog.locator(".ww-modal__body")
  const box = await body.boundingBox()
  if (!touch) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.wheel(0, end ? 100_000 : -100_000)
  } else {
    const cdp = await page.context().newCDPSession(page)
    try {
      for (let i = 0; i < 40; i++) {
        if (
          await body.evaluate(
            (el, end) =>
              end ? el.scrollHeight - el.clientHeight - el.scrollTop <= 1 : el.scrollTop <= 1,
            end,
          )
        )
          break
        const x = Math.round(box.x + box.width / 2)
        const from = Math.round(box.y + box.height * (end ? 0.85 : 0.15))
        const to = Math.round(box.y + box.height * (end ? 0.15 : 0.85))
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x, y: from }],
        })
        for (let step = 1; step <= 8; step++) {
          await cdp.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x, y: Math.round(from + ((to - from) * step) / 8) }],
          })
        }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
        await page.waitForTimeout(40)
      }
    } finally {
      await cdp.detach()
    }
  }
  await page.waitForFunction(
    ({ selector, end }) => {
      const el = document.querySelector(selector)
      return end ? el.scrollHeight - el.clientHeight - el.scrollTop <= 1 : el.scrollTop <= 1
    },
    {
      selector: `dialog[aria-label="${await dialog.getAttribute("aria-label")}"] .ww-modal__body`,
      end,
    },
  )
}

test(
  "sheet content has one scroll owner and every input method reaches its end",
  { timeout: 240_000 },
  async () => {
    await mkdir(output, { recursive: true })
    const html = (await readFile(path.join(walletDir, "index.html"), "utf8")).replace(
      'src="/src/boot.tsx"',
      'src="/test/browser/sheetScrolling.fixture.tsx"',
    )
    const { server, origin } = await startCaptureServer(5498, {
      clientEntries: ["test/browser/sheetScrolling.fixture.tsx"],
      plugins: [
        {
          name: "sheet-scrolling-fixture",
          enforce: "pre",
          resolveId(source, importer) {
            const owner = importer?.split("?")[0]
            if (owner === addresses && source === "@obsidion/front-core") return "\0scroll-contexts"
            if (owner === config && source === "../features/operations/operations")
              return "\0scroll-operations"
          },
          load(id) {
            if (id === "\0scroll-contexts") return contexts
            if (id === "\0scroll-operations")
              return "export const useLeavingLosesTransaction = () => false"
          },
          configureServer(vite) {
            vite.middlewares.use(async (req, res, next) => {
              if (new URL(req.url, "http://localhost").pathname !== "/") return next()
              res.setHeader("Content-Type", "text/html")
              res.end(await vite.transformIndexHtml("/", html))
            })
          },
        },
      ],
    })
    let browser
    const reports = []
    try {
      browser = await chromium.launch({ headless: true })
      const base = localBaseUrl(origin)
      for (const viewport of [
        { width: 1280, height: 832 },
        { width: 1280, height: 480 },
        { width: 641, height: 667 },
        { width: 640, height: 667, touch: true },
        { width: 390, height: 667, touch: true },
        { width: 844, height: 390, touch: true },
      ]) {
        for (const [sheet, label] of [
          ["calculator", "Earnings calculator"],
          ["addresses", "Contract addresses"],
          ["error", "Scroll regression"],
          ["json", "JSON errors"],
        ]) {
          const report = { viewport, sheet, ok: false }
          reports.push(report)
          const context = await browser.newContext({
            viewport,
            reducedMotion: "reduce",
            hasTouch: !!viewport.touch,
            isMobile: !!viewport.touch,
            serviceWorkers: "block",
          })
          await context.grantPermissions(["local-network-access"], { origin: base.origin })
          await installCaptureGuard(context, base, report)
          await context.addInitScript(
            ({ profileUrl, origin }) => {
              if (location.origin !== origin) return
              sessionStorage.setItem(
                "webwallet.preview-config-draft",
                JSON.stringify({
                  profileUrl,
                  payload: JSON.stringify({
                    versions: Object.fromEntries(
                      Array.from({ length: 25 }, (_, i) => [`${i}.0.0`, null]),
                    ),
                  }),
                }),
              )
            },
            { profileUrl: `${base.origin}/__ui-capture/profile.json`, origin: base.origin },
          )
          const page = await context.newPage()
          page.setDefaultTimeout(30_000)
          const name = `${viewport.width}x${viewport.height}-${sheet}`
          try {
            await page.goto(`${base.origin}/?sheet=${sheet}`, { waitUntil: "domcontentloaded" })
            if (sheet === "json")
              await page.getByRole("button", { name: "Show errors", exact: true }).click()
            const dialog = page.locator(`dialog[aria-label="${label}"]:modal`)
            await dialog.waitFor()
            await page.evaluate(() => document.fonts.ready)
            await dialog.locator(":scope > .ww-modal").evaluate((el) =>
              Promise.all(
                el
                  .getAnimations({ subtree: true })
                  .filter((a) => a.effect?.getTiming().iterations !== Infinity)
                  .map((a) => a.finished.catch(() => {})),
              ),
            )
            report.initial = await geometry(dialog)
            assert.deepEqual(report.initial.nested, [], `${name}: nested vertical scroll container`)
            assert.ok(report.initial.max > 0, `${name}: long content exercises overflow`)
            assert.ok(
              report.initial.body.top > report.initial.card.top &&
                report.initial.body.bottom < report.initial.card.bottom,
              `${name}: scroll area clears corners`,
            )
            await gesture(page, dialog, !!viewport.touch, true)
            report.end = await geometry(dialog)
            const last = dialog.locator(".ww-modal__body button").last()
            if (await last.count()) {
              const box = await last.boundingBox()
              assert.ok(
                box.y >= report.end.body.top - 1 &&
                  box.y + box.height <= report.end.body.bottom + 1,
                `${name}: final control is reachable`,
              )
              await last.click({ trial: true })
            }
            await page.screenshot({
              path: path.join(output, `${name}-end.png`),
              animations: "disabled",
            })
            await gesture(page, dialog, !!viewport.touch, false)
            if (report.initial.rail) {
              const g = await geometry(dialog)
              assert.ok(g.thumb.height < g.rail.height, `${name}: thumb reflects overflow`)
              await page.mouse.move(g.thumb.x + g.thumb.width / 2, g.thumb.y + g.thumb.height / 2)
              await page.mouse.down()
              await page.mouse.move(
                g.thumb.x + g.thumb.width / 2,
                g.rail.bottom - g.thumb.height / 2 + 2,
                { steps: 8 },
              )
              await page.mouse.up()
              report.drag = await geometry(dialog)
              assert.ok(
                Math.abs(report.drag.scrollTop - report.drag.max) <= 1,
                `${name}: dragging reaches the bottom`,
              )
              assert.ok(
                Math.abs(report.drag.thumb.bottom - report.drag.rail.bottom) <= 1,
                `${name}: thumb ends with the content`,
              )
            }
            if (sheet === "calculator") {
              await dialog.getByRole("button", { name: "1 year", exact: true }).click()
              await gesture(page, dialog, !!viewport.touch, true)
              report.expanded = await geometry(dialog)
              assert.ok(
                report.expanded.max > report.initial.max,
                `${name}: changed content updates overflow`,
              )
            }
            assert.deepEqual(verificationErrors(report), [])
            report.ok = true
          } catch (error) {
            report.error = error.stack
            await page
              .screenshot({ path: path.join(output, `${name}-failure.png`) })
              .catch(() => {})
          } finally {
            await context.close()
            await writeFile(path.join(output, "report.json"), JSON.stringify(reports, null, 2))
          }
        }
      }
      assert.ok(
        reports.every((report) => report.ok),
        JSON.stringify(
          reports
            .filter((report) => !report.ok)
            .map(({ viewport, sheet, error }) => ({ viewport, sheet, error })),
        ),
      )
    } finally {
      await browser?.close()
      await server.close()
    }
  },
)
