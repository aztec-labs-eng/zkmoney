import { expect, test } from "../support/test"

const PROFILE_REQUEST = "**/profiles/*.json"

test("boots on the baked profile when the config service is unreachable", async ({ page }) => {
  await page.route(PROFILE_REQUEST, (route) => route.abort("failed"))
  await page.goto("/")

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
