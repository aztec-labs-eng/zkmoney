import { expect, test } from "@playwright/test"
import { addVirtualAuthenticator, FLOW_TIMEOUT, forwardBrowserProblems } from "../support/browser"
import { onboard } from "../support/onboarding"

const home = (page: import("@playwright/test").Page) => page.getByText("Balance", { exact: true })
const unlock = (page: import("@playwright/test").Page) =>
  page.getByRole("button", { name: "Unlock with passkey" })

// The cached master key: once a session has committed with its passkey, a reload and a new tab open
// the wallet with no ceremony, and a logout in one tab ends the session in every tab.
test("a committed session reopens without a prompt, and a logout elsewhere ends it", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  const handle = `sc${Date.now().toString(36)}`
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)
  await onboard(page, handle, FLOW_TIMEOUT)

  // Reload: the cache proves out against the stored account and the unlock screen never shows.
  await page.reload()
  await expect(home(page)).toBeVisible({ timeout: 180_000 })
  await expect(unlock(page)).toHaveCount(0)
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem("webwallet.msk")!).credentialId),
  ).toEqual(await page.evaluate(() => localStorage.getItem("webwallet.credentialId")))

  // A second tab shares the origin's cache and opens the same way.
  const other = await context.newPage()
  forwardBrowserProblems(other, "other tab")
  await other.goto("/")
  await expect(home(other)).toBeVisible({ timeout: 180_000 })
  await expect(unlock(other)).toHaveCount(0)

  // Logout in the second tab removes the cache and the pointers; the first tab notices and
  // reloads onto the claim page instead of writing under a session that is gone.
  await other.getByRole("button", { name: "Logout" }).click()
  await other.getByRole("button", { name: "Logout" }).last().click()
  await expect(other).toHaveURL(/\/claim$/, { timeout: 60_000 })
  await expect(page).toHaveURL(/\/claim$/, { timeout: 60_000 })
  expect(await page.evaluate(() => localStorage.getItem("webwallet.msk"))).toBeNull()
})
