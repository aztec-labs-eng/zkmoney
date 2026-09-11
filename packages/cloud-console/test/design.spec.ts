import { expect, test } from "@playwright/test"
import { fixture, record, source } from "./fixtures"

const rows = Array.from({ length: 20 }, (_, index) => ({
  ...record("staging", String(10482 - index)),
  title: `Wallet report ${index + 1}`,
  context: [
    "wallet-init",
    "wallet-sync",
    "balance-refresh",
    "send-payment",
    "deposit-status",
    "session-restore",
    "note-discovery",
    "account-recovery",
  ][index % 8],
  timestamp: new Date(Date.parse("2026-09-11T10:46:32Z") - index * 180000).toISOString(),
}))

test.beforeEach(async ({ context }) => {
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === "http://127.0.0.1:5440"
      ? route.fallback()
      : route.abort(),
  )
})

test("shows six complete submissions above the fold with compact filters", async ({
  page,
  context,
}) => {
  await fixture(context, { rows: { staging: rows } })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/environments/staging/reports/error-reports")
  await expect(page.locator("tbody tr")).toHaveCount(20)
  await expect(page.getByRole("region", { name: "Daily submission counts" })).toBeVisible()
  await expect(page.getByLabel("Context", { exact: true })).not.toBeVisible()
  for (const row of (await page.locator("tbody tr").all()).slice(0, 6)) {
    const box = (await row.boundingBox())!
    expect(box.y).toBeGreaterThan(60)
    expect(box.y + box.height).toBeLessThanOrEqual(900)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440)
})

test("narrows daily and context counts without widening exact selected UTC bounds", async ({
  page,
  context,
}) => {
  const { calls } = await fixture(context)
  const to = "2026-09-11T10:24:33.123457Z"
  await page.goto(
    `/environments/staging/reports/error-reports?from=2026-09-10T09:10:00.000001Z&to=${to}`,
  )
  await page
    .getByRole("button", { name: "2026-09-11: 1 submissions, filter to this day", exact: true })
    .click()
  await expect
    .poll(() =>
      calls.some(
        (call) =>
          call.action === "records" &&
          call.query.from === "2026-09-11T00:00:00.000Z" &&
          call.query.to === to &&
          !call.query.cursor,
      ),
    )
    .toBe(true)
  await page
    .getByRole("region", { name: "Context submission counts" })
    .getByRole("button", { name: "wallet-init", exact: true })
    .click()
  await expect
    .poll(() =>
      calls.some(
        (call) =>
          call.action === "summary" && call.query.context === "wallet-init" && call.query.to === to,
      ),
    )
    .toBe(true)
  await expect(page.locator("tbody tr")).toHaveCount(1)
})

test("supports keyboard tabs, copying IDs, summary expansion and refresh without losing the tab", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  const { calls } = await fixture(context)
  await page.goto("/environments/staging/reports/error-reports")
  const report = page.getByRole("button", { name: "staging · Failed to load wallet", exact: true })
  const scrollBeforeOpen = await page.evaluate(() => window.scrollY)
  await report.click()
  const detail = page.getByRole("complementary")
  await expect(detail.getByRole("tab", { name: "Message", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await expect(page.getByRole("region", { name: "Daily submission counts" })).not.toBeVisible()
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollBeforeOpen)
  const summaries = calls.filter((call) => call.action === "summary").length
  await page.getByRole("button", { name: "Show summary", exact: true }).click()
  await expect(page.getByRole("region", { name: "Daily submission counts" })).toBeVisible()
  await page.getByRole("button", { name: "Hide summary", exact: true }).click()
  expect(calls.filter((call) => call.action === "summary")).toHaveLength(summaries)
  await detail.getByRole("tab", { name: "Message", exact: true }).focus()
  await page.keyboard.press("ArrowRight")
  await expect(detail.getByRole("tab", { name: "Diagnostics", exact: true })).toBeFocused()
  await expect(detail.getByRole("tabpanel", { name: "Diagnostics", exact: true })).toContainText(
    "at loadWallet",
  )
  await page.keyboard.press("End")
  await expect(detail.getByRole("tab", { name: "Metadata", exact: true })).toBeFocused()
  await expect(detail.getByRole("tabpanel", { name: "Metadata", exact: true })).toContainText(
    "fixture-report-stream",
  )
  await page.getByRole("button", { name: "Copy report ID", exact: true }).click()
  await expect(detail.getByRole("status")).toHaveText("Report ID copied.")
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("9223372036854775807")
  const previous = calls.filter((call) => call.action === "detail").length
  await page.getByRole("button", { name: "Refresh", exact: true }).click()
  await expect
    .poll(() => calls.filter((call) => call.action === "detail").length)
    .toBe(previous + 1)
  await expect(detail.getByRole("tab", { name: "Metadata", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await detail.getByRole("tab", { name: "Metadata", exact: true }).focus()
  await page.keyboard.press("Escape")
  await expect(report).toBeFocused()
})

for (const [width, height] of [
  [390, 844],
  [402, 879],
  [390, 667],
]) {
  test(`restores mobile list focus and scroll at ${width}×${height}`, async ({ page, context }) => {
    await fixture(context, { rows: { staging: rows } })
    await page.setViewportSize({ width, height })
    await page.goto("/environments/staging/reports/error-reports")
    const report = page.getByRole("button", { name: "Wallet report 15", exact: true })
    await report.scrollIntoViewIfNeeded()
    const scroll = await page.evaluate(() => window.scrollY)
    expect(scroll).toBeGreaterThan(100)
    await report.click()
    await expect(page.getByRole("complementary")).toBeVisible()
    await expect(page.getByRole("region", { name: "Staging results" })).not.toBeVisible()
    await expect(page.getByLabel("Environment", { exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.getByRole("button", { name: "Back to reports" }).click()
    await expect(report).toBeFocused()
    expect(Math.abs((await page.evaluate(() => window.scrollY)) - scroll)).toBeLessThan(3)
    await report.click()
    await page.goBack()
    await expect(report).toBeFocused()
    expect(Math.abs((await page.evaluate(() => window.scrollY)) - scroll)).toBeLessThan(3)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}

test("keeps partial-result warnings visible when a report collapses the summary", async ({
  page,
  context,
}) => {
  await fixture(context, { partial: true })
  await page.goto("/environments/staging/reports/error-reports")
  await page.getByRole("button", { name: "staging · Failed to load wallet", exact: true }).click()
  await expect(
    page.getByText("Partial summary. Counts may be incomplete.", { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByText("Partial results. Some submissions may be missing.", { exact: true }),
  ).toBeVisible()
  await expect(page.getByText("One partition could not be read.", { exact: true })).toHaveCount(2)
})

test("keeps reports available when the summary fails without presenting a zero count", async ({
  page,
  context,
}) => {
  await fixture(context, {
    failure: (call) =>
      call.action === "summary" ? { error: "query_timeout", status: 504 } : undefined,
  })
  await page.goto("/environments/staging/reports/error-reports")
  await expect(page.getByRole("heading", { name: "Query timed out", exact: true })).toBeVisible()
  await expect(
    page.getByRole("button", { name: "staging · Failed to load wallet", exact: true }),
  ).toBeVisible()
  await expect(page.getByText("Matching submissions", { exact: true })).toHaveCount(0)
})

test("shows only supported filters and validates advanced fields before sending a query", async ({
  page,
  context,
}) => {
  const { calls } = await fixture(context, {
    environments: [{ id: "staging", label: "Staging", availability: "ready", sources: [source] }],
  })
  await page.goto("/environments/staging/reports/error-reports")
  await expect(page.locator("tbody tr")).toHaveCount(2)
  const initial = calls.filter((call) => ["records", "search"].includes(call.action)).length
  await page.getByLabel("Time range").selectOption("custom")
  await expect(page.getByLabel("From (UTC, inclusive)")).toBeVisible()
  await page.getByLabel("Search title or message").fill("xy")
  await page.getByRole("button", { name: "Apply filters" }).click()
  await expect(page.getByRole("alert")).toHaveText("Enter at least three search characters.")
  await page.getByLabel("Search title or message").fill("")
  await page.getByLabel("From (UTC, inclusive)").fill("2026-01-01T00:00")
  await page.getByLabel("To (UTC, exclusive)").fill("2026-09-11T00:00")
  await page.getByRole("button", { name: "Apply filters" }).click()
  await expect(page.getByRole("alert")).toHaveText("Use a valid UTC range of up to 90 days.")
  expect(calls.filter((call) => ["records", "search"].includes(call.action))).toHaveLength(initial)
})
