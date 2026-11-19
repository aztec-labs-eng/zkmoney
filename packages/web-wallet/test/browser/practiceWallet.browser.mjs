import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium, expect } from "@playwright/test"
import { build, preview } from "vite"

let browser, server, origin, dir

before(
  async () => {
    dir = await mkdtemp(join(tmpdir(), "wallet-practice-"))
    process.env.VITE_SIGNUP_DEMO = "true"
    process.env.VITE_BACKUP_PASSKEY_SETTINGS = "true"
    await build({ logLevel: "error", build: { outDir: dir } })
    server = await preview({
      build: { outDir: dir },
      preview: { host: "127.0.0.1", port: 0, open: false },
    })
    origin = server.resolvedUrls.local[0]
    browser = await chromium.launch()
  },
  { timeout: 120_000 },
)

after(async () => {
  await browser?.close()
  await server?.close()
  if (dir) await rm(dir, { recursive: true, force: true })
})

test("retry after a failed seed starts a fresh practice wallet and preserves its exit", async () => {
  const context = await browser.newContext()
  try {
    await context.addInitScript(() => {
      if (performance.getEntriesByType("navigation")[0]?.type === "reload") return
      const fetch = window.fetch
      Object.defineProperty(window, "fetch", {
        configurable: true,
        get: () => fetch,
        set: () => {
          throw new Error("Cannot install practice RPC")
        },
      })
    })
    const page = await context.newPage()
    await page.goto(origin + "?=demo#from-signup")
    await expect(page.getByRole("alert")).toContainText("Cannot install practice RPC")
    await page.getByRole("button", { name: "Retry" }).click()
    await expect(page.getByText("$100.00", { exact: true }).first()).toBeVisible()
    await expect(page.getByRole("link", { name: "Exit demo" })).toHaveAttribute("href", "/")
  } finally {
    await context.close()
  }
})

test("Exit preserves the signup destination without Navigation API or referrer", async () => {
  const context = await browser.newContext()
  try {
    await context.addInitScript(() =>
      Object.defineProperty(window, "navigation", { value: undefined }),
    )
    const page = await context.newPage()
    for (const [hash, path] of [
      ["#from-signup", "/"],
      ["#from-fixture", "/demo-signup"],
      ["", "/demo-signup"],
    ]) {
      await page.goto(origin + "?=demo" + hash)
      const exit = page.getByRole("link", { name: "Exit demo" })
      await expect(exit).toHaveAttribute("href", path)
      await exit.click()
      await expect(page).toHaveURL(new URL(path, origin).href)
    }
  } finally {
    await context.close()
  }
})

for (const width of [390, 1280]) {
  test(`the practice wallet at ${width}px stays isolated through navigation, a send and exit`, async () => {
    const context = await browser.newContext({
      viewport: { width, height: 844 },
      reducedMotion: "reduce",
    })
    try {
      const unexpected = []
      await context.exposeBinding("unexpectedPracticeAccess", (_, key) => unexpected.push(key))
      await context.addInitScript(() => {
        if (location.pathname !== "/" || location.search !== "?=demo") return
        for (const [host, keys] of [
          [window, ["ethereum", "indexedDB", "localStorage", "sessionStorage", "caches", "open"]],
          [navigator, ["credentials", "storage", "clipboard", "mediaDevices", "serviceWorker"]],
        ]) {
          for (const key of keys) {
            Object.defineProperty(host, key, {
              configurable: false,
              get() {
                window.unexpectedPracticeAccess(key)
                throw new DOMException("Disabled by this browser", "SecurityError")
              },
            })
          }
        }
      })
      await context.route("**/*", (route) => {
        const request = route.request()
        if (
          request.url().startsWith(origin) &&
          request.method() === "GET" &&
          !new URL(request.url()).pathname.startsWith("/svc/")
        )
          return route.continue()
        unexpected.push(request.url())
        return route.abort()
      })
      const page = await context.newPage()
      page.on("pageerror", (error) => unexpected.push(error.message))
      await page.goto(origin + "demo-signup")
      await page.evaluate(() => {
        localStorage.setItem("practice-isolation-test", "unchanged")
        sessionStorage.setItem("practice-isolation-test", "unchanged")
      })
      const signup = await page.getByTestId("activation-home").innerText()
      await page.getByRole("link", { name: "Explore demo wallet" }).click()
      await expect(page.getByText("$100.00", { exact: true }).first()).toBeVisible()
      await expect(page.getByTestId("backup-nudge")).toHaveCount(0)
      const nav = async (name) => {
        if (width === 390) await page.getByRole("button", { name: "Open menu" }).click()
        await page
          .getByRole("navigation", { name: "Primary navigation" })
          .getByRole("button", { name, exact: true })
          .click()
      }
      for (const name of [
        "Savings",
        "Deposit",
        "Requests",
        "Withdraw",
        "Activity",
        "Settings",
        "Send",
      ]) {
        await nav(name)
        await expect(page).toHaveURL(new RegExp(`\\?=demo#/${name.toLowerCase()}$`))
      }
      await page
        .getByRole("button", { name: /mira-demo/ })
        .first()
        .click()
      await page.goBack()
      await expect(page).toHaveURL(/\?=demo#\/send$/)
      await page
        .getByRole("button", { name: /mira-demo/ })
        .first()
        .click()
      await page.getByPlaceholder("$0.00").fill("5")
      await page.getByRole("button", { name: "Send funds", exact: true }).click()
      await page.getByRole("button", { name: "Confirm practice send" }).click()
      await expect(page.getByText("-$5.00", { exact: true }).first()).toBeVisible()
      await nav("Home")
      await expect(page.getByText("$95.00", { exact: true }).first()).toBeVisible()
      await page.getByRole("link", { name: "Exit demo" }).click()
      assert.equal(await page.getByTestId("activation-home").innerText(), signup)
      assert.deepEqual(
        await page.evaluate(() =>
          [localStorage, sessionStorage].map((s) => s.getItem("practice-isolation-test")),
        ),
        ["unchanged", "unchanged"],
      )
      await page.goto(origin + "?=demo")
      await expect(page.getByText("$100.00", { exact: true }).first()).toBeVisible()
      assert.deepEqual(unexpected, [])
    } finally {
      await context.close()
    }
  })
}
