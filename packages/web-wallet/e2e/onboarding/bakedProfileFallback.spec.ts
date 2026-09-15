import { expect, test } from "@playwright/test"

// The bundle under test was built against the sandbox profile on 8083, so it carries that
// document baked in. Aborting only the profile request leaves the oxide manifest — served by the
// same process — reachable, so what fails is exactly the fetch the snapshot stands in for.
const PROFILE_REQUEST = "**/profiles/*.json"

test("boots on the baked profile when the config service is unreachable", async ({ page }) => {
  await page.route(PROFILE_REQUEST, (route) => route.abort("failed"))
  await page.goto("/")

  // No identity → the claim page, which is full-bleed: the notice must sit above it.
  await expect(page).toHaveURL(/\/claim$/)
  const notice = page.getByRole("status")
  await expect(notice).toContainText("configuration service could not be reached")
  await expect(notice.getByRole("button", { name: "Reload" })).toBeVisible()
})

test("shows no notice while the profile is served", async ({ page }) => {
  await page.goto("/")
  await expect(page).toHaveURL(/\/claim$/)
  await expect(page.getByRole("status")).toHaveCount(0)
})
