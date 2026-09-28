import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "@playwright/test"
import {
  addVirtualAuthenticator,
  assertionCount,
  continueSignIn,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  readWalletKey,
  signInPrompt,
  waitForWalletHook,
  walletEntries,
} from "../support/browser"
import { onboard } from "../support/onboarding"

const home = (page: import("@playwright/test").Page) => page.getByText("Balance", { exact: true })
// A warm reload must never show a sign-in prompt: the cached key opens the wallet with no ceremony.
const SESSION_KEYS = [
  "webwallet.identity",
  "webwallet.storageId",
  "webwallet.credentialId",
  "webwallet.msk",
]

// The cached master key: once a session has committed with its passkey, a reload and a later tab
// open the wallet with no ceremony, and a logout in one tab ends the session in every tab. Logging
// back in on the page the logout left reloads it, so the wallet reads this account's records rather
// than the ones loaded while signed out. The wallet database admits one tab per rollup, so the
// tabs take turns holding it.
test("a committed session reopens without a prompt, logs back in after a logout, and a logout removes it", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  const handle = suiteHandle("sc")
  const authenticator = await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)
  await onboard(page, handle, FLOW_TIMEOUT)

  // Reload: the cache proves out against the stored account and the unlock screen never shows.
  await page.reload()
  await expect(home(page)).toBeVisible({ timeout: 180_000 })
  await expect(signInPrompt(page)).toHaveCount(0)
  expect(
    (JSON.parse((await readWalletKey(page, "webwallet.msk"))!) as { credentialId: string })
      .credentialId,
  ).toEqual(await readWalletKey(page, "webwallet.credentialId"))

  // /enter itself, plain and with the handle a post-switch reload carries: the arrival probe enters
  // from the cache — no sign-in screen, no prompt, no assertion signed. Leave the wallet origin
  // first so the old document releases its OPFS handles before the fresh arrival starts a PXE.
  const before = await assertionCount(authenticator)
  for (const path of ["/enter", `/enter?handle=${handle}&strict=1`]) {
    await page.goto("about:blank")
    await page.goto(path)
    await expect(home(page)).toBeVisible({ timeout: 180_000 })
    await expect(page.getByTestId("sign-in-start")).toHaveCount(0)
    await expect(signInPrompt(page)).toHaveCount(0)
  }
  expect(await assertionCount(authenticator)).toBe(before)

  // Log out, then Log in on the /claim page the logout loaded. Its record stores loaded while
  // signed out, so the sign-in must replace the page (the marker goes) before reaching Home.
  // This tab holds the virtual authenticator.
  const storageId = await readWalletKey(page, "webwallet.storageId")
  await page.getByRole("button", { name: "Log out" }).click()
  await page.getByRole("button", { name: "Log out" }).last().click()
  await expect(page).toHaveURL(/\/claim$/, { timeout: 60_000 })
  await page.evaluate(() => Object.assign(window, { signedOutPage: true }))
  await page.getByRole("button", { name: "Log in", exact: true }).click()
  await continueSignIn(page, 120_000)
  await expect(home(page)).toBeVisible({ timeout: 180_000 })
  expect(await page.evaluate(() => "signedOutPage" in window)).toBe(false)
  expect(await readWalletKey(page, "webwallet.storageId")).toBe(storageId)

  // Close the first tab so its storage locks are released before the next tab boots. Navigating
  // away does not guarantee the old document's workers and their OPFS handles are gone in time.
  await page.close()
  const other = await context.newPage()
  forwardBrowserProblems(other, "other tab")
  await other.goto("/")
  await expect(home(other)).toBeVisible({ timeout: 180_000 })
  await expect(signInPrompt(other)).toHaveCount(0)

  // Logging out removes the whole session tuple, so nothing is left for another tab to reopen
  // from. A tab already open keeps its key in memory: the store admits one tab per rollup, and
  // nothing watches the pointers on behalf of the others — the session is single-tab by design.
  await other.getByRole("button", { name: "Log out" }).click()
  await other.getByRole("button", { name: "Log out" }).last().click()
  await expect(other).toHaveURL(/\/claim$/, { timeout: 60_000 })
  expect(await Promise.all(SESSION_KEYS.map((key) => readWalletKey(other, key)))).toEqual([
    null,
    null,
    null,
    null,
  ])
})

// A logout clears the session from every other rollup's database too, or, while another tab holds
// one of them, removes nothing and says to close the other tabs.
test("a logout clears another rollup's database, and refuses while that database is held", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  const handle = suiteHandle("xr")
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)
  await onboard(page, handle, FLOW_TIMEOUT)

  const tuple = {
    "webwallet.storageId": "other-sid",
    "webwallet.credentialId": "other-cred",
    "webwallet.msk": "other-key",
    "obsidion.other-sid.contacts": "[]",
  }
  // The logout below replaces the document, so each read waits for the new one's hook.
  const other = async (version: string) => {
    await waitForWalletHook(page)
    return page.evaluate((v) => window.__zkmWalletStorage!.readOther(v), version)
  }
  await page.evaluate(
    async ({ tuple }) => {
      await window.__zkmWalletStorage!.seedOther("999998", tuple)
      await window.__zkmWalletStorage!.seedOther("999999", tuple)
      await window.__zkmWalletStorage!.holdOther("999999")
    },
    { tuple },
  )

  const logOut = async () => {
    await page.getByRole("button", { name: "Log out" }).click()
    await page.getByRole("button", { name: "Log out" }).last().click()
  }
  await logOut()
  await expect(page.getByText("Couldn't sign out. Try again.")).toBeVisible({ timeout: 60_000 })
  await expect(page).not.toHaveURL(/\/claim$/)
  await page.evaluate(() => window.__zkmWalletStorage!.releaseOther("999999"))
  expect(await other("999998")).toMatchObject({ "webwallet.msk": "other-key" })
  // The refused logout left the session saved; a reload reopens it from the cache.
  await page.reload()
  await expect(home(page)).toBeVisible({ timeout: 180_000 })

  await logOut()
  await expect(page).toHaveURL(/\/claim$/, { timeout: 60_000 })
  for (const version of ["999998", "999999"]) {
    expect(await other(version)).toEqual({ "obsidion.other-sid.contacts": "[]" })
  }
})

// The wallet database admits one document per rollup: a second tab stops at boot with Retry, and
// Retry opens it once the first tab has closed.
test("a second tab on the same rollup stops at boot and opens after the first closes", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  forwardBrowserProblems(page)
  const logIn = (p: import("@playwright/test").Page) =>
    p.getByRole("button", { name: "Log in", exact: true })
  await page.goto("/claim")
  await expect(logIn(page)).toBeVisible({ timeout: 180_000 })

  const second = await context.newPage()
  forwardBrowserProblems(second, "second tab")
  await second.goto("/claim")
  await expect(second.getByText("zk.money is already open")).toBeVisible({ timeout: 60_000 })

  // The closed tab's lock is released shortly after `close()` returns, so Retry until it opens.
  await page.close()
  const alreadyOpen = second.getByText("zk.money is already open")
  await expect(async () => {
    if (await alreadyOpen.isVisible()) await second.getByRole("button", { name: "Retry" }).click()
    await expect(logIn(second)).toBeVisible({ timeout: 5_000 })
  }).toPass({ timeout: 180_000, intervals: [1_000] })
})

// A browser that last ran a build without rollup partitions holds its session at the top level.
// The first boot with a wallet database adopts everything but the cached key, so the account is
// remembered and one passkey prompt reopens it.
test(
  "a pre-partition session is adopted and reopens after one unlock",
  async ({ context, page }) => {
    test.setTimeout(FLOW_TIMEOUT)
    const handle = suiteHandle("su")
    const authenticator = await addVirtualAuthenticator(context, page)
    forwardBrowserProblems(page)
    await onboard(page, handle, FLOW_TIMEOUT)

    // A browser from before rollup partitions: everything at the top level, no wallet database.
    const session = await walletEntries(page)
    await page.evaluate(async (entries) => {
      await window.__zkmWalletStorage!.drop()
      for (const [key, value] of Object.entries(entries)) {
        if (key !== "webwallet.msk") localStorage.setItem(key, value)
      }
    }, session)

    const before = await assertionCount(authenticator)
    await page.reload()
    await expect(page.getByRole("button", { name: "Unlock with passkey" })).toBeVisible({
      timeout: 180_000,
    })
    await continueSignIn(page, 120_000)
    await expect(home(page)).toBeVisible({ timeout: 180_000 })
    expect(await assertionCount(authenticator)).toBe(before + 1)
    // The adopted keys left the top level; device keys such as the passkey environment stay there.
    expect(
      await page.evaluate(
        (keys) => keys.map((k) => localStorage.getItem(k)),
        [...SESSION_KEYS, "webwallet.identity"],
      ),
    ).toEqual([null, null, null, null, null])
  },
)
