import { expect, test } from "@playwright/test"
import { fixture, record, type Call } from "./fixtures"

const route = "/environments/staging/reports/error-reports"
const reportName = "staging · Failed to load wallet"

test.beforeEach(async ({ context }) => {
  await context.route("**/*", (request) =>
    new URL(request.request().url()).origin === "http://127.0.0.1:5440"
      ? request.fallback()
      : request.abort(),
  )
})

test("retains rows, summary, detail tab and focus during a manual refresh, then replaces the cursor sequence", async ({
  page,
  context,
}) => {
  let hold = false
  const pending = new Map<string, () => void>()
  const rows = Array.from({ length: 52 }, (_, index) => ({
    ...record("staging", String(1000 - index)),
    title: index === 0 ? reportName : `Stored report ${index}`,
  }))
  const { calls } = await fixture(context, {
    rows: { staging: rows },
    delay: (call) =>
      hold && ["records", "detail", "summary"].includes(call.action)
        ? new Promise<void>((resolve) => pending.set(call.action, resolve))
        : undefined,
  })
  await page.goto(route)
  await expect(page.locator("tbody tr")).toHaveCount(50)
  await page.getByRole("button", { name: "Load more", exact: true }).click()
  await expect(page.locator("tbody tr")).toHaveCount(52)
  await page.getByRole("button", { name: reportName, exact: true }).click()
  const diagnostics = page.getByRole("tab", { name: "Diagnostics", exact: true })
  await diagnostics.click()
  await page.getByRole("button", { name: "Show summary", exact: true }).click()
  await expect(page.locator(".count-card strong")).toHaveText("52")
  hold = true
  const refresh = page.getByRole("button", { name: "Refresh", exact: true })
  await refresh.click()
  await expect.poll(() => pending.has("records") && pending.has("detail")).toBe(true)
  await expect(refresh).toHaveAttribute("aria-disabled", "true")
  await expect(refresh).toBeFocused()
  await expect(page.locator("tbody tr")).toHaveCount(52)
  await expect(page.locator(".count-card strong")).toHaveText("52")
  await expect(diagnostics).toHaveAttribute("aria-selected", "true")
  await expect(page.getByRole("tabpanel", { name: "Diagnostics", exact: true })).toContainText(
    "at loadWallet",
  )
  await expect(
    page.getByText("Refreshing Staging reports… Showing previous results.", { exact: true }),
  ).toBeVisible()
  await refresh.press("Enter")
  expect(calls.filter((call) => call.action === "records" && !call.query.cursor)).toHaveLength(2)
  expect(calls.filter((call) => call.action === "records").at(-1)?.query.cursor).toBeUndefined()
  pending.get("records")!()
  pending.get("detail")!()
  await expect(page.locator("tbody tr")).toHaveCount(50)
  await expect.poll(() => pending.has("summary")).toBe(true)
  await expect(page.locator(".count-card strong")).toHaveText("52")
  await expect(
    page.getByText("Refreshing summary… Previous counts remain visible.", { exact: true }),
  ).toBeVisible()
  pending.get("summary")!()
  hold = false
  await expect(
    page.getByText("Refreshing summary… Previous counts remain visible.", { exact: true }),
  ).toHaveCount(0)
  await expect(refresh).toBeFocused()
  await expect(diagnostics).toHaveAttribute("aria-selected", "true")
  await page.getByRole("button", { name: "Load more", exact: true }).click()
  await expect(page.locator("tbody tr")).toHaveCount(52)
  const firstAfterRefresh = calls.filter((call) => call.action === "summary").at(-1)!
  expect(calls.filter((call) => call.action === "records").at(-1)?.query.asOf).toBe(
    firstAfterRefresh.query.asOf,
  )
})

test("a failed refresh removes retained content and reports the failure", async ({
  page,
  context,
}) => {
  let fail = false
  await fixture(context, {
    failure: (call) =>
      fail && ["records", "detail"].includes(call.action)
        ? { error: "unavailable", status: 503 }
        : undefined,
  })
  await page.goto(route)
  await page.getByRole("button", { name: reportName, exact: true }).click()
  await page.getByRole("tab", { name: "Diagnostics", exact: true }).click()
  fail = true
  await page.getByRole("button", { name: "Refresh", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Source unavailable", exact: true })).toHaveCount(
    2,
  )
  await expect(page.locator("tbody tr")).toHaveCount(0)
  await expect(page.getByText("Matching submissions", { exact: true })).toHaveCount(0)
  await expect(page.locator(".diagnostics")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Refresh", exact: true })).toHaveAttribute(
    "aria-disabled",
    "false",
  )
})

test("switching environment clears retained refresh content and any exiting detail immediately", async ({
  page,
  context,
}) => {
  let hold = false
  const pending: (() => void)[] = []
  await fixture(context, {
    delay: (call: Call) =>
      hold && (call.environment === "staging" || call.action === "sources")
        ? new Promise<void>((resolve) => pending.push(resolve))
        : undefined,
  })
  await page.goto(route)
  await page.getByRole("button", { name: reportName, exact: true }).click()
  await expect(page.getByRole("tabpanel", { name: "Message", exact: true })).toBeVisible()
  hold = true
  await page.getByRole("button", { name: "Refresh", exact: true }).click()
  await expect(
    page.getByText("Refreshing Staging reports… Showing previous results.", { exact: true }),
  ).toBeVisible()
  await page.getByRole("button", { name: "Close report details", exact: true }).click()
  await page.getByLabel("Environment", { exact: true }).selectOption("production")
  await expect(page.getByText("Loading Production sources…", { exact: true })).toBeVisible()
  await expect(page.locator("tbody tr")).toHaveCount(0)
  await expect(page.locator(".detail-presence")).toHaveCount(0)
  await expect(page.locator(".count-card")).toHaveCount(0)
  hold = false
  pending.forEach((resolve) => resolve())
  await expect(
    page.getByRole("button", { name: "production · Failed to load wallet", exact: true }),
  ).toBeVisible()
  await expect(page.getByText(reportName, { exact: true })).toHaveCount(0)
})

test("reduced motion keeps filters, detail navigation and keyboard focus usable", async ({
  page,
  context,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await fixture(context)
  await page.goto(route)
  await expect(page.locator(".day-bar span").first()).toBeVisible()
  await expect(page.locator(".day-bar span").first()).toHaveCSS("animation-name", "none")
  const more = page.getByRole("button", { name: "More filters", exact: true })
  await more.click()
  await expect(page.getByLabel("Context", { exact: true })).toBeVisible()
  await more.click()
  await expect(page.getByLabel("Context", { exact: true })).not.toBeVisible()
  expect(
    await page.locator(".filters .motion-collapse").evaluate((el) => (el as HTMLElement).inert),
  ).toBe(true)
  const row = page.getByRole("button", { name: reportName, exact: true })
  await row.click()
  await expect(page.locator(".detail-presence")).toHaveCSS("animation-name", "none")
  await page.getByRole("tab", { name: "Message", exact: true }).press("ArrowRight")
  await expect(page.getByRole("tab", { name: "Diagnostics", exact: true })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(page.locator(".detail-presence")).toHaveCount(0)
  await expect(row).toBeFocused()
})

test("entrance animations settle and detail exit cannot retain keyboard focus", async ({
  page,
  context,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await fixture(context)
  await page.goto(route)
  const row = page.getByRole("button", { name: reportName, exact: true })
  await expect(page.locator(".daily-chart")).toBeVisible()
  await expect
    .poll(() =>
      page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length),
    )
    .toBe(0)
  await row.click()
  await expect(page.locator(".detail-presence")).toHaveCSS(
    "animation-name",
    "cloud-console-detail-in",
  )
  await page
    .getByRole("button", { name: "Close report details", exact: true })
    .evaluate((el) => (el as HTMLButtonElement).click())
  const exiting = page.locator('.detail-presence[data-exiting="true"]')
  expect(await exiting.evaluate((el) => (el as HTMLElement).inert)).toBe(true)
  await expect(row).toBeFocused()
  await expect(exiting).toHaveCount(0)
  await expect
    .poll(() =>
      page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length),
    )
    .toBe(0)
})

test("refresh requests a new summary even when the server returns the same cutoff", async ({
  page,
  context,
}) => {
  const { calls } = await fixture(context, { asOf: "2026-09-11T11:00:00.000000Z" })
  await page.goto(route)
  await expect(page.locator(".count-card strong")).toHaveText("2")
  const before = calls.filter((call) => call.action === "summary").length
  await page.getByRole("button", { name: "Refresh", exact: true }).click()
  await expect.poll(() => calls.filter((call) => call.action === "summary").length).toBe(before + 1)
  await expect(page.locator(".count-card strong")).toHaveText("2")
  expect(
    new Set(calls.filter((call) => call.action === "summary").map((call) => call.query.asOf)).size,
  ).toBe(1)
})

test("desktop detail interactions keep the page in place after the entrance settles", async ({
  page,
  context,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await fixture(context, {
    rows: {
      staging: Array.from({ length: 24 }, (_, index) => ({
        ...record("staging", String(1000 - index)),
        title: `Report ${index}`,
      })),
    },
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(route)
  await page.getByRole("button", { name: "Report 0", exact: true }).click()
  await expect
    .poll(() =>
      page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length),
    )
    .toBe(0)
  const originalScroll = await page.evaluate(() => window.scrollY)
  await page.locator(".detail-report-title").click()
  await page.getByRole("tab", { name: "Diagnostics", exact: true }).click()
  await page.getByRole("tab", { name: "Metadata", exact: true }).click()
  expect(await page.evaluate(() => window.scrollY)).toBe(originalScroll)
  await expect(page.locator(".detail-presence")).toHaveCSS("transform", "none")
})
