import { expect, test } from "@playwright/test"
import {
  fixture,
  rawDetail,
  rawMessage,
  rawTitle,
  record,
  secondSource,
  sha,
  source,
  type Call,
} from "./fixtures"

const reportName = "staging · Failed to load wallet"

test("uses the dynamic registry, prefers ready staging, and labels results", async ({
  page,
  context,
}, testInfo) => {
  const { calls } = await fixture(context)
  await page.goto("/")
  await expect(page).toHaveURL(/\/environments\/staging\/reports\/error-reports$/)
  await expect(page.getByRole("button", { name: reportName, exact: true })).toBeVisible()
  await expect(page.getByRole("heading", { name: "Submissions Staging" })).toBeVisible()
  await expect(page.getByText("Matching submissions", { exact: true })).toBeVisible()
  await expect(page.getByRole("region", { name: "Daily submission counts" })).toBeVisible()
  await expect(page.getByRole("region", { name: "Context submission counts" })).toBeVisible()
  await expect(page.getByText("Unknown", { exact: true })).toHaveCount(4)
  expect(calls.filter((call) => call.action === "detail")).toHaveLength(0)
  await page.screenshot({ path: testInfo.outputPath("cloud-console-desktop.png"), fullPage: true })
  await page.getByLabel("Environment", { exact: true }).selectOption("preview-eu")
  await expect(page.getByRole("heading", { name: "Submissions Preview EU" })).toBeVisible()
  await expect(
    page.getByRole("button", { name: "preview-eu · Failed to load wallet" }),
  ).toBeVisible()
  expect(calls.filter((call) => call.action === "session")).toHaveLength(1)
})

test("honors deep links and renders maximum raw fields, Unicode and bigint IDs as inert text", async ({
  page,
  context,
}) => {
  const row = {
    ...record("production"),
    title: rawTitle,
    message: rawMessage,
    detail: rawDetail,
    context: null,
    platform: null,
    appVersion: sha,
  }
  await fixture(context, { rows: { production: [row] } })
  await page.goto(`/environments/production/reports/error-reports/${row.id}`)
  const detail = page.getByRole("complementary", { name: `Submission #${row.id}` })
  await expect(detail.getByRole("heading", { name: rawTitle, exact: true })).toHaveText(rawTitle)
  await expect(
    detail.getByRole("tabpanel", { name: "Message", exact: true }).locator("pre"),
  ).toHaveText(rawMessage)
  await detail.getByRole("tab", { name: "Diagnostics", exact: true }).click()
  await expect(detail.getByRole("tabpanel", { name: "Diagnostics" }).locator("pre")).toHaveText(
    rawDetail,
  )
  await expect(detail.locator(".detail-tags").getByText(sha, { exact: true })).toBeVisible()
  await expect(detail.locator(".stored-time")).toHaveText("2026-09-11 10:24:33.123456 UTC")
  await expect(detail.getByText("fixture-report-stream")).not.toBeVisible()
  await detail.getByRole("tab", { name: "Metadata", exact: true }).click()
  await expect(detail.getByText("fixture-report-stream")).toBeVisible()
  expect(
    await page.evaluate(() => (window as unknown as { reportExecuted?: boolean }).reportExecuted),
  ).toBeUndefined()
  await expect(detail.locator("img,script,a")).toHaveCount(0)
})

test("keeps separate tabs and browser history scoped to each environment", async ({
  page,
  context,
}) => {
  const { calls } = await fixture(context)
  await page.goto("/environments/staging/reports/error-reports")
  const other = await context.newPage()
  await other.goto("/environments/production/reports/error-reports")
  await expect(page.getByRole("button", { name: reportName })).toBeVisible()
  await expect(
    other.getByRole("button", { name: "production · Failed to load wallet" }),
  ).toBeVisible()
  await page.getByLabel("Environment", { exact: true }).selectOption("preview-eu")
  await expect(other.getByLabel("Environment", { exact: true })).toHaveValue("production")
  await page.goBack()
  await expect(page.getByRole("button", { name: reportName })).toBeVisible()
  expect(calls.filter((call) => call.action === "session")).toHaveLength(2)
})

test("falls back only on a fresh visit and preserves explicit unavailable selections", async ({
  page,
  context,
}) => {
  const { environments } = await fixture(context, {
    environments: [
      { id: "staging", label: "Staging", availability: "unavailable", sources: [source] },
      { id: "production", label: "Production", availability: "ready", sources: [source] },
    ],
  })
  await page.goto("/")
  await expect(page.getByLabel("Environment", { exact: true })).toHaveValue("production")
  await page.goto("/environments/staging/reports/error-reports")
  await expect(page.getByRole("heading", { name: "Staging is unavailable" })).toBeVisible()
  await expect(page.getByLabel("Environment", { exact: true })).toHaveValue("staging")
  environments[0].availability = "ready"
  await page.getByRole("button", { name: "Reload environments" }).click()
  await expect(page.getByRole("button", { name: reportName })).toBeVisible()
})

test("shows empty registries and unknown URL selections explicitly", async ({ page, context }) => {
  const { environments } = await fixture(context, { environments: [] })
  await page.goto("/")
  await expect(page.getByRole("heading", { name: "No environments available" })).toBeVisible()
  environments.push({ id: "staging", label: "Staging", availability: "ready", sources: [source] })
  await page.goto("/environments/missing/reports/error-reports")
  await expect(page.getByRole("heading", { name: "Environment not available" })).toBeVisible()
  await expect(page.getByLabel("Environment", { exact: true })).toHaveValue("missing")
})

test("filters via POST without exposing search in URLs or history and matches summary cutoff", async ({
  page,
  context,
}) => {
  const { calls, environments } = await fixture(context)
  for (const environment of environments) {
    environment.sources = [
      source,
      {
        ...secondSource,
        filters: source.filters,
        capabilities: { ...secondSource.capabilities, search: true },
      },
    ]
  }
  await page.goto("/environments/staging/reports/error-reports")
  await expect(page.getByRole("button", { name: reportName })).toBeVisible()
  await page.getByLabel("Search title or message").fill("Failed to load")
  await page.getByRole("button", { name: "More filters" }).click()
  await page.getByLabel("App version / full SHA").fill(sha)
  await page.getByLabel("Report ID", { exact: true }).fill("9223372036854775807")
  await page.getByLabel("From (UTC, inclusive)").fill("2026-09-10T00:00")
  await page.getByLabel("To (UTC, exclusive)").fill("2026-09-12T00:00")
  await page.getByRole("button", { name: "Apply filters" }).click()
  await expect(page.getByRole("button", { name: reportName })).toBeVisible()
  await expect
    .poll(
      () =>
        calls.filter((call) => call.action === "summary" && call.query.search === "Failed to load")
          .length,
    )
    .toBe(1)
  expect(page.url()).toContain(`appVersion=${sha}`)
  expect(page.url()).not.toContain("Failed")
  expect(await page.evaluate(() => JSON.stringify(history.state))).not.toContain("Failed")
  const search = calls.find((call) => call.action === "search")!
  expect(search.method).toBe("POST")
  expect(search.headers["x-csrf-token"]).toBe("fixture-csrf")
  expect(search.query).toMatchObject({
    appVersion: sha,
    reportId: "9223372036854775807",
    from: "2026-09-10T00:00:00Z",
    to: "2026-09-12T00:00:00Z",
    limit: 50,
  })
  expect(calls.every((call) => !call.url.includes("Failed") && !call.url.includes("search="))).toBe(
    true,
  )
  const summary = calls.find((call) => call.action === "summary" && call.query.search)!
  expect(summary.query.asOf).toBeDefined()
  await page.getByLabel("Environment", { exact: true }).selectOption("production")
  await expect(page.getByLabel("Search title or message")).toHaveValue("Failed to load")
  await expect(
    page.getByRole("button", { name: "production · Failed to load wallet" }),
  ).toBeVisible()
  await expect
    .poll(() =>
      calls.some(
        (call) =>
          call.environment === "production" &&
          call.action === "summary" &&
          call.method === "POST" &&
          call.query.search === "Failed to load",
      ),
    )
    .toBe(true)
  expect(
    calls.find((call) => call.environment === "production" && call.action === "search"),
  ).toMatchObject({ method: "POST", query: { search: "Failed to load", appVersion: sha } })
  await page.getByLabel("Source", { exact: true }).selectOption(secondSource.id)
  await expect(page.getByLabel("Search title or message")).toHaveValue("Failed to load")
  await expect
    .poll(() =>
      calls.some(
        (call) =>
          call.environment === "production" &&
          call.sourceId === secondSource.id &&
          call.action === "search" &&
          call.method === "POST" &&
          call.query.search === "Failed to load",
      ),
    )
    .toBe(true)
  await page.getByLabel("Source", { exact: true }).selectOption(source.id)
  await expect(page.getByLabel("Search title or message")).toHaveValue("Failed to load")
  expect(page.url()).not.toContain("Failed")
  expect(await page.evaluate(() => JSON.stringify(history.state))).not.toContain("Failed")
  expect(calls.every((call) => !call.url.includes("Failed") && !call.url.includes("search="))).toBe(
    true,
  )
  await page.reload()
  await expect(page.getByLabel("Search title or message")).toHaveValue("")
  await expect(page.getByLabel("App version / full SHA")).toHaveValue(sha)
})

test("derives a seven-day UTC range when only an older To value is supplied", async ({
  page,
  context,
}) => {
  const { calls } = await fixture(context)
  await page.goto("/environments/staging/reports/error-reports")
  await page.getByRole("button", { name: "More filters" }).click()
  await page.getByLabel("To (UTC, exclusive)").fill("2026-08-22T12:34:56")
  await page.getByRole("button", { name: "Apply filters" }).click()
  await expect(page.getByLabel("From (UTC, inclusive)")).toHaveValue("2026-08-15T12:34:56")
  await expect
    .poll(() =>
      calls.some(
        (call) =>
          call.action === "summary" &&
          call.query.from === "2026-08-15T12:34:56.000Z" &&
          call.query.to === "2026-08-22T12:34:56Z",
      ),
    )
    .toBe(true)
  const query = new URL(page.url()).searchParams
  expect(query.get("from")).toBe("2026-08-15T12:34:56.000Z")
  expect(query.get("to")).toBe("2026-08-22T12:34:56Z")
  await expect(page.getByRole("heading", { name: "No matching submissions" })).toBeVisible()
})

test("keeps pagination stable, resets cursors on switching, and refreshes manually", async ({
  page,
  context,
}) => {
  const rows = Array.from({ length: 55 }, (_, index) => ({
    ...record("staging", String(1000 - index)),
    title: `Submission ${index}`,
  }))
  const { calls } = await fixture(context, {
    rows: { staging: rows, production: [record("production")] },
  })
  await page.goto("/environments/staging/reports/error-reports")
  await expect(page.locator("tbody tr")).toHaveCount(50)
  await page.getByRole("button", { name: "Load more" }).click()
  await expect(page.locator("tbody tr")).toHaveCount(55)
  const second = calls.find((call) => call.query.cursor)!
  const summary = calls.find((call) => call.action === "summary")!
  expect(second.query.asOf).toBe(summary.query.asOf)
  rows.unshift({ ...record("staging", "2000"), title: "Newly committed report" })
  await expect(page.getByRole("button", { name: "Newly committed report" })).toHaveCount(0)
  await page.getByRole("button", { name: "Refresh", exact: true }).click()
  await expect(page.getByRole("button", { name: "Newly committed report" })).toBeVisible()
  await expect(page.locator("tbody tr")).toHaveCount(50)
  await page.getByLabel("Environment", { exact: true }).selectOption("production")
  await expect(page.locator("tbody tr")).toHaveCount(1)
  expect(
    calls.filter((call) => call.environment === "production").every((call) => !call.query.cursor),
  ).toBe(true)
})

test("uses a second adapter through the same shell and strips unsupported filters", async ({
  page,
  context,
}) => {
  const { calls } = await fixture(context)
  await page.goto(`/environments/staging/reports/error-reports?appVersion=${sha}`)
  await expect(page.getByRole("button", { name: reportName })).toBeVisible()
  await page.getByLabel("Search title or message").fill("Failed to load")
  await page.getByRole("button", { name: "Apply filters" }).click()
  await page.getByLabel("Source", { exact: true }).selectOption(secondSource.id)
  await expect(page.getByLabel("Search title or message")).toHaveCount(0)
  await expect(page.getByLabel("App version / full SHA")).toHaveCount(0)
  await expect(
    page.getByText("Submission summaries are not supported by this source."),
  ).toBeVisible()
  expect(page.url()).not.toContain("appVersion")
  await page.getByRole("button", { name: reportName }).click()
  await page.getByRole("tab", { name: "Payload", exact: true }).click()
  await expect(page.getByRole("complementary").locator("pre").last()).toContainText(
    "fixture-adapter",
  )
  expect(
    calls
      .filter((call) => call.sourceId === secondSource.id)
      .every((call) => call.action !== "summary" && !call.query.appVersion && !call.query.search),
  ).toBe(true)
  await page.getByLabel("Source", { exact: true }).selectOption(source.id)
  await expect(page.getByLabel("Search title or message")).toHaveValue("")
})

test("discards delayed list, summary and detail results when switching environments", async ({
  page,
  context,
}) => {
  const held = new Map<string, () => void>()
  let delayAction = "records"
  const { calls } = await fixture(context, {
    delay: (call) =>
      call.environment === "staging" &&
      (call.action === delayAction ||
        (delayAction === "both" && ["summary", "detail"].includes(call.action)))
        ? new Promise<void>((resolve) => held.set(call.action, resolve))
        : undefined,
  })
  await page.goto("/environments/staging/reports/error-reports")
  await expect.poll(() => held.has("records")).toBe(true)
  await page.getByLabel("Environment", { exact: true }).selectOption("production")
  await expect(
    page.getByRole("button", { name: "production · Failed to load wallet" }),
  ).toBeVisible()
  held.get("records")!()
  await expect(page.getByRole("button", { name: reportName })).toHaveCount(0)
  delayAction = "both"
  await page.getByLabel("Environment", { exact: true }).selectOption("staging")
  await page.getByRole("button", { name: reportName }).click()
  await expect.poll(() => held.has("summary") && held.has("detail")).toBe(true)
  await page.getByLabel("Environment", { exact: true }).selectOption("production")
  await page.getByRole("button", { name: "production · Failed to load wallet" }).click()
  await expect(page.getByRole("complementary").locator(".detail-report-title")).toHaveText(
    "production · Failed to load wallet",
  )
  held.get("summary")!()
  held.get("detail")!()
  await expect(page.getByRole("complementary").locator(".detail-report-title")).toHaveText(
    "production · Failed to load wallet",
  )
  expect(calls.filter((call) => call.action === "session")).toHaveLength(1)
})

for (const [error, status, title] of [
  ["query_timeout", 504, "Query timed out"],
  ["forbidden", 403, "Access denied"],
  ["unavailable", 503, "Source unavailable"],
] as const) {
  test(`shows ${error} without affecting another environment`, async ({ page, context }) => {
    await fixture(context, {
      failure: (call) =>
        call.environment === "staging" && call.action === "records" ? { error, status } : undefined,
    })
    await page.goto("/environments/staging/reports/error-reports")
    await expect(page.getByRole("heading", { name: title })).toBeVisible()
    await page.getByLabel("Environment", { exact: true }).selectOption("production")
    await expect(
      page.getByRole("button", { name: "production · Failed to load wallet" }),
    ).toBeVisible()
  })
}

test("distinguishes initial sign-in, access denial, expired sessions, and missing details", async ({
  page,
  context,
}) => {
  let failure: Call["action"] | undefined
  await fixture(context, {
    failure: (call) =>
      call.action === failure ? { error: "unauthenticated", status: 401 } : undefined,
  })
  await page.goto("/environments/staging/reports/error-reports/1234567")
  await expect(page.getByRole("heading", { name: "Report not available" })).toBeVisible()
  failure = "records"
  await page.getByRole("button", { name: "Refresh", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Session expired", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible()
  await expect(page.locator("tbody tr")).toHaveCount(0)
})

test("supports keyboard detail navigation and narrow screens with visible environment labels", async ({
  page,
  context,
}, testInfo) => {
  await fixture(context)
  await page.goto("/environments/staging/reports/error-reports")
  await page.getByRole("button", { name: "More filters" }).click()
  const contextFilter = page.getByLabel("Context", { exact: true })
  await contextFilter.fill("wallet-init")
  await contextFilter.press("Enter")
  await expect(page).toHaveURL(/context=wallet-init/)
  await expect(contextFilter).toBeFocused()
  const apply = page.getByRole("button", { name: "Apply filters" })
  await contextFilter.fill("")
  await apply.focus()
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/error-reports$/)
  await expect(apply).toBeFocused()
  const report = page.getByRole("button", { name: reportName })
  await report.focus()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("heading", { name: "Submission #9223372036854775807" })).toBeFocused()
  await expect(page.getByRole("complementary").getByText("Staging", { exact: true })).toHaveCount(2)
  await page.screenshot({ path: testInfo.outputPath("cloud-console-detail.png"), fullPage: true })
  await page.keyboard.press("Escape")
  await expect(report).toBeFocused()
  await page.setViewportSize({ width: 390, height: 844 })
  await report.click()
  await expect(page.getByRole("complementary").getByText("Staging", { exact: true })).toHaveCount(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath("cloud-console-mobile.png"), fullPage: true })
})

test("refreshes an open detail without moving keyboard focus", async ({ page, context }) => {
  const { calls, rows } = await fixture(context)
  await page.goto("/environments/staging/reports/error-reports")
  await page.getByRole("button", { name: reportName }).click()
  const detail = page.getByRole("complementary")
  await expect(detail.locator(".detail-report-title")).toHaveText(reportName)
  await detail.getByRole("tab", { name: "Diagnostics", exact: true }).click()
  const previous = calls.filter((call) => call.action === "detail").length
  rows.staging[0].detail = "Updated diagnostics after refresh"
  const refresh = page.getByRole("button", { name: "Refresh", exact: true })
  await refresh.focus()
  await page.keyboard.press("Enter")
  await expect
    .poll(() => calls.filter((call) => call.action === "detail").length)
    .toBe(previous + 1)
  await expect(
    detail.getByRole("tabpanel", { name: "Diagnostics", exact: true }).locator("pre"),
  ).toHaveText("Updated diagnostics after refresh")
  await expect(refresh).toBeFocused()
})

for (const status of [401, 403]) {
  test(`handles initial session status ${status} before requesting data`, async ({
    page,
    context,
  }) => {
    const { calls } = await fixture(context, { sessionFailure: status })
    await page.goto("/environments/production/reports/error-reports/42")
    await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible()
    if (status === 403)
      await expect(page.getByRole("heading", { name: "Access denied" })).toBeVisible()
    expect(calls.every((call) => call.action === "session")).toBe(true)
  })
}

test("clears report data after logout and does not load unsupported operations", async ({
  page,
  context,
}) => {
  const unsupported = {
    ...source,
    capabilities: { list: false, get: false, search: false, summarize: false },
  }
  const { calls } = await fixture(context, {
    environments: [
      { id: "staging", label: "Staging", availability: "ready", sources: [unsupported] },
    ],
  })
  await page.goto("/environments/staging/reports/error-reports/42")
  await expect(page.getByRole("heading", { name: "Listing is not supported" })).toBeVisible()
  await expect(page.getByRole("heading", { name: "Details are not supported" })).toBeVisible()
  expect(calls.every((call) => ["session", "environments", "sources"].includes(call.action))).toBe(
    true,
  )
  await page.getByLabel("Account menu").click()
  await page.getByRole("button", { name: "Sign out", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Signed out", exact: true })).toBeVisible()
  await expect(page.getByRole("complementary")).toHaveCount(0)
})

for (const [error, heading] of [
  ["forbidden", "Access denied"],
  ["unavailable", "Source unavailable"],
  ["unauthenticated", "Session expired"],
]) {
  test(`shows the ${error} sign-in callback failure with a retry action`, async ({
    page,
    context,
  }) => {
    await fixture(context, { sessionFailure: 401 })
    await page.goto(`/?error=${error}`)
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible()
  })
}
