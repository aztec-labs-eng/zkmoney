import { expect, test } from "@playwright/test"

// The desktop launcher's settings page from the built bundle, with the wallet's own code blocked:
// it has to open and save when the wallet cannot start. No launcher runs here, so the test injects
// the state the launcher would and answers its two POSTs.
test("the desktop settings page renders and saves without the wallet's code", async ({ page }) => {
  await page.addInitScript(() => {
    ;(window as unknown as { __ZKMONEY_DESKTOP_SETTINGS__: unknown }).__ZKMONEY_DESKTOP_SETTINGS__ =
      {
        token: "e2e-token",
        values: {},
        sources: {},
        problems: [],
        builtAt: "2026-09-01T00:00:00.000Z",
        profile: { url: null, overridden: false, baked: null },
        profileProbe: null,
      }
  })
  const walletCode: string[] = []
  await page.route(/\/assets\/walletBoot-[^/]*\.js$/, (route) => {
    walletCode.push(route.request().url())
    return route.abort()
  })
  const posts: { path: string; token: unknown }[] = []
  await page.route("**/desktop-settings/*", async (route) => {
    posts.push({
      path: new URL(route.request().url()).pathname,
      token: route.request().postDataJSON().token,
    })
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, status: "accepted" }),
    })
  })

  await page.goto("/desktop-settings")
  await expect(
    page.getByRole("heading", { name: "zk.money Desktop — endpoint settings" }),
  ).toBeVisible({ timeout: 60_000 })
  await page.getByLabel("Aztec node URL").fill("https://node.example")
  // A sandbox build: a flat profile URL passes.
  await page.getByLabel("Configuration URL").fill("http://localhost:8083/profiles/sandbox.json")
  await page.getByRole("button", { name: "Save & relaunch wallet" }).click()

  await expect(page.getByTestId("dsettings-status")).toContainText("Relaunching…")
  expect(posts).toEqual([
    { path: "/desktop-settings/save", token: "e2e-token" },
    { path: "/desktop-settings/relaunch", token: "e2e-token" },
  ])
  const record = await page.evaluate(() => localStorage.getItem("webwallet.endpoints"))
  expect(JSON.parse(record!)).toEqual({ node: "https://node.example" })
  expect(walletCode).toEqual([])
})
