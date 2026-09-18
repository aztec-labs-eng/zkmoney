import { suiteHandle } from "../../../../scripts/e2e/suite-client"
import { expect, test } from "@playwright/test"
import {
  addVirtualAuthenticator,
  continuePastPhoneSteps,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
} from "../support/browser"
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
// open the wallet with no ceremony, and a logout in one tab ends the session in every tab. Logging
// back in on the page the logout left reloads it, so the wallet reads this account's records rather
// than the ones loaded while signed out. The PXE's storage lock admits one tab at a time, so the
// tabs take turns holding it.
test("a committed session reopens without a prompt, logs back in after a logout, and a logout removes it", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  const handle = suiteHandle("sc")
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

  // Log out, then Log in on the /claim page the logout loaded. Its record stores loaded while
  // signed out, so the sign-in must replace the page (the marker goes) before reaching Home.
  // This tab holds the virtual authenticator.
  const storageId = await page.evaluate(() => localStorage.getItem("webwallet.storageId"))
  await page.getByRole("button", { name: "Logout" }).click()
  await page.getByRole("button", { name: "Logout" }).last().click()
  await expect(page).toHaveURL(/\/claim$/, { timeout: 60_000 })
  await page.evaluate(() => Object.assign(window, { signedOutPage: true }))
  await page.getByRole("button", { name: "Log in", exact: true }).click()
  await continuePastPhoneSteps(page)
  await expect(home(page)).toBeVisible({ timeout: 180_000 })
  expect(await page.evaluate(() => "signedOutPage" in window)).toBe(false)
  expect(await page.evaluate(() => localStorage.getItem("webwallet.storageId"))).toBe(storageId)

  // Close the first tab so its PXE storage lock is released before the next tab boots. Navigating
  // away does not guarantee the old document's worker and its OPFS handles are gone in time.
  await page.close()
  const other = await context.newPage()
  forwardBrowserProblems(other, "other tab")
  await other.goto("/")
  await expect(home(other)).toBeVisible({ timeout: 180_000 })
  await expect(unlock(other)).toHaveCount(0)

  // Logging out removes the whole session tuple, so nothing is left for another tab to reopen
  // from. A tab already open keeps its key in memory: the store admits one tab per origin, and
  // nothing watches the pointers on behalf of the others — the session is single-tab by design.
  await other.getByRole("button", { name: "Logout" }).click()
  await other.getByRole("button", { name: "Logout" }).last().click()
  await expect(other).toHaveURL(/\/claim$/, { timeout: 60_000 })
  expect(
    await other.evaluate((keys) => keys.map((k) => localStorage.getItem(k)), SESSION_KEYS),
  ).toEqual([null, null, null, null])
})
