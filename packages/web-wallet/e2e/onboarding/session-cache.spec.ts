import { expect, test } from "@playwright/test"
import { addVirtualAuthenticator, FLOW_TIMEOUT, forwardBrowserProblems } from "../support/browser"
import { onboard } from "../support/onboarding"

const home = (page: import("@playwright/test").Page) => page.getByText("Balance", { exact: true })
const unlock = (page: import("@playwright/test").Page) =>
  page.getByRole("button", { name: "Unlock with passkey" })
const SESSION_KEYS = [
  "webwallet.identity",
  "webwallet.storageId",
  "webwallet.credentialId",
  "webwallet.msk",
]

// The cached master key: once a session has committed with its passkey, a reload and a later tab
// open the wallet with no ceremony, and a logout in one tab ends the session in every tab. The
// PXE's storage lock admits one tab at a time, so the tabs take turns holding it.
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

  // A later tab shares the origin's cache and opens the same way once the first has let go.
  await page.goto("about:blank")
  const other = await context.newPage()
  forwardBrowserProblems(other, "other tab")
  await other.goto("/")
  await expect(home(other)).toBeVisible({ timeout: 180_000 })
  await expect(unlock(other)).toHaveCount(0)

  // The first tab returns on a payment link while the second holds the PXE. A logout in the second
  // tab removes the cache and the pointers; the first notices, drops its key, and reloads in place
  // (its URL intact) instead of writing under a session that is gone, then lands where a signed-out
  // visitor with that link lands.
  await page.goto("/link#not-a-link")
  await page.evaluate(() => {
    ;(window as unknown as { __sessionCacheMarker: boolean }).__sessionCacheMarker = true
  })
  await other.getByRole("button", { name: "Logout" }).click()
  await other.getByRole("button", { name: "Logout" }).last().click()
  await expect(other).toHaveURL(/\/claim$/, { timeout: 60_000 })
  await expect
    .poll(
      () =>
        page.evaluate(
          () => (window as unknown as { __sessionCacheMarker?: boolean }).__sessionCacheMarker,
        ),
      { timeout: 60_000 },
    )
    .toBeUndefined()
  expect(new URL(page.url()).hash).toBe("#not-a-link")
  expect(
    await page.evaluate((keys) => keys.map((k) => localStorage.getItem(k)), SESSION_KEYS),
  ).toEqual([null, null, null, null])
})
