import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "../support/test"
import {
  addVirtualAuthenticator,
  assertionCount,
  continueSignIn,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  profileRollupVersion,
  readWalletKey,
  releaseWalletStores,
  signInPrompt,
  waitForWalletHook,
  walletEntries,
} from "../support/browser"
import { onboard } from "../support/onboarding"

const home = (page: import("@playwright/test").Page) => page.getByText(/^(Balance|Main account)$/i)
// A warm reload must never show a sign-in prompt: the cached key opens the wallet with no ceremony.
const SESSION_KEYS = [
  "webwallet.identity",
  "webwallet.storageId",
  "webwallet.credentialId",
  "webwallet.msk",
]
// Device preferences an older build left at the top level. The boot carries them into device state
// and keeps the copy for one release.
const PREF_KEYS = [
  "webwallet.hide-balances",
  "webwallet.passkey-names",
  "webwallet.passkeyEnv",
  "webwallet.local-refusals",
  "webwallet.hide-deposit-privacy-disclaimer",
  "webwallet.hide-paylink-info",
  "webwallet.ticket-intro-seen",
  "webwallet.local-passkey-hint-shown",
]
const OLDER_PREFS: Record<string, string> = {
  "webwallet.hide-balances": "true",
  "webwallet.hide-paylink-info": "true",
  "webwallet.local-refusals": "1",
}

// The cached master key: once a session has committed with its passkey, a reload and a later tab
// open the wallet with no ceremony, and a logout in one tab ends the session in every tab. Logging
// back in on the page the logout left reloads it, so the wallet reads this account's records rather
// than the ones loaded while signed out. Only one tab runs the wallet, so the tabs take turns.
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
  // from the cache — no sign-in screen, no prompt, no assertion signed. Each arrival starts once
  // the document before it has let go of the tab and its stores: one that starts sooner finds the
  // wallet open in another tab.
  const before = await assertionCount(authenticator)
  for (const path of ["/enter", `/enter?handle=${handle}&strict=1`]) {
    await releaseWalletStores(page)
    await page.goto(path)
    await expect(home(page)).toBeVisible({ timeout: 180_000 })
    await expect(page.getByTestId("sign-in-start")).toHaveCount(0)
    await expect(signInPrompt(page)).toHaveCount(0)
  }
  expect(await assertionCount(authenticator)).toBe(before)

  // Log out, then sign in from the /claim page the logout loaded. Its record stores loaded while
  // signed out, so the sign-in must replace the page (the marker goes) before reaching Home.
  // This tab holds the virtual authenticator.
  const storageId = await readWalletKey(page, "webwallet.storageId")
  await page.getByRole("button", { name: "Log out" }).click()
  await page.getByRole("button", { name: "Log out" }).last().click()
  await expect(page).toHaveURL(/\/claim$/, { timeout: 60_000 })
  await page.evaluate(() => Object.assign(window, { signedOutPage: true }))
  await page.getByTestId("have-wallet").click()
  await continueSignIn(page, 120_000)
  await expect(home(page)).toBeVisible({ timeout: 180_000 })
  expect(await page.evaluate(() => "signedOutPage" in window)).toBe(false)
  expect(await readWalletKey(page, "webwallet.storageId")).toBe(storageId)

  // Close the first tab so the next one boots as the active tab. Navigating away does not
  // guarantee the old document's workers and their OPFS handles are gone in time.
  await page.close()
  const other = await context.newPage()
  forwardBrowserProblems(other, "other tab")
  await other.goto("/")
  await expect(home(other)).toBeVisible({ timeout: 180_000 })
  await expect(signInPrompt(other)).toHaveCount(0)

  // Logging out removes the whole session tuple, so nothing is left for another tab to reopen
  // from. A tab already open keeps its key in memory: only one tab runs the wallet, and nothing
  // watches the pointers on behalf of the others — the session is single-tab by design.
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

test("a logout clears the session from every other rollup's database", async ({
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
    },
    { tuple },
  )

  await page.getByRole("button", { name: "Log out" }).click()
  await page.getByRole("button", { name: "Log out" }).last().click()
  await expect(page).toHaveURL(/\/claim$/, { timeout: 60_000 })
  for (const version of ["999998", "999999"]) {
    expect(await other(version)).toEqual({ "obsidion.other-sid.contacts": "[]" })
  }
})

// A browser that last ran a build keeping wallet state in localStorage starts signed out: none of
// that state reaches the wallet database, and the boot removes it. The PXE store stays, and the
// passkey reopens the same account.
test("an upgraded browser starts fresh and the passkey finds the account", async ({
  context,
  page,
  request,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  const handle = suiteHandle("su")
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)
  await onboard(page, handle, FLOW_TIMEOUT)
  const rollup = await profileRollupVersion(request)
  const session = await walletEntries(page)
  const address = (JSON.parse(session["webwallet.identity"]) as { address: string }).address

  // The next document opens an empty wallet database, as on a browser that never ran this build,
  // and finds the session where older builds kept it: in this rollup's partition and at the top level.
  const legacy: Record<string, string> = {}
  for (const [key, value] of Object.entries(session)) {
    legacy[`rollup.${rollup}.${key}`] = value
    if (/^(webwallet\.|obsidion\.)/.test(key)) legacy[key] = value
  }
  Object.assign(legacy, OLDER_PREFS)
  await page.addInitScript(
    ({ keys, legacy }) => {
      if (sessionStorage.getItem("zkm-e2e-upgraded")) return
      sessionStorage.setItem("zkm-e2e-upgraded", "1")
      window.__zkmWalletSeed = Object.fromEntries(keys.map((key) => [key, null]))
      for (const [key, value] of Object.entries(legacy)) localStorage.setItem(key, value)
    },
    { keys: Object.keys(session), legacy },
  )
  await page.reload()
  await expect(page).toHaveURL(/\/claim$/, { timeout: 180_000 })
  const entries = await walletEntries(page)
  const signedIn = [...SESSION_KEYS, "obsidion.obsidion_web_passkey_identity_map"]
  expect(signedIn.filter((key) => key in entries)).toEqual([])
  const prefs = Object.fromEntries(
    Object.entries(legacy).filter(([key]) => PREF_KEYS.includes(key)),
  )
  expect(
    await page.evaluate(
      (keys) => keys.filter((key) => localStorage.getItem(key) !== null),
      Object.keys(legacy).filter((key) => !(key in prefs)),
    ),
  ).toEqual([])
  expect(Object.fromEntries(Object.keys(prefs).map((key) => [key, entries[key]]))).toEqual(prefs)
  expect(
    await page.evaluate(
      (keys) => Object.fromEntries(keys.map((key) => [key, localStorage.getItem(key)])),
      Object.keys(prefs),
    ),
  ).toEqual(prefs)

  // The arrival starts once this document has let go of the tab and its stores.
  await releaseWalletStores(page)
  await page.goto("/enter")
  await continueSignIn(page, 120_000)
  await expect(home(page)).toBeVisible({ timeout: 180_000 })
  const identity = JSON.parse((await readWalletKey(page, "webwallet.identity"))!) as {
    address: string
  }
  expect(identity.address).toBe(address)
})
