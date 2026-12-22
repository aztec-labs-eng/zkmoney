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
import { homeScreen, logOut } from "../support/wallet"

const home = (page: import("@playwright/test").Page) => homeScreen(page)
const SESSION_KEYS = [
  "webwallet.identity",
  "webwallet.storageId",
  "webwallet.credentialId",
  "webwallet.msk",
]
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

test("a committed session reopens without a prompt, logs back in after a logout, and a logout removes it", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  const handle = suiteHandle("sc")
  const authenticator = await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)
  await onboard(page, handle, FLOW_TIMEOUT)

  await page.reload()
  await expect(home(page)).toBeVisible({ timeout: 180_000 })
  await expect(signInPrompt(page)).toHaveCount(0)
  expect(
    (JSON.parse((await readWalletKey(page, "webwallet.msk"))!) as { credentialId: string })
      .credentialId,
  ).toEqual(await readWalletKey(page, "webwallet.credentialId"))

  const before = await assertionCount(authenticator)
  for (const path of ["/enter", `/enter?handle=${handle}&strict=1`]) {
    await releaseWalletStores(page)
    await page.goto(path)
    await expect(home(page)).toBeVisible({ timeout: 180_000 })
    await expect(page.getByTestId("sign-in-start")).toHaveCount(0)
    await expect(signInPrompt(page)).toHaveCount(0)
  }
  expect(await assertionCount(authenticator)).toBe(before)

  const storageId = await readWalletKey(page, "webwallet.storageId")
  await logOut(page)
  await page.evaluate(() => Object.assign(window, { signedOutPage: true }))
  await page.getByTestId("have-wallet").click()
  await continueSignIn(page, 120_000)
  await expect(home(page)).toBeVisible({ timeout: 180_000 })
  expect(await page.evaluate(() => "signedOutPage" in window)).toBe(false)
  expect(await readWalletKey(page, "webwallet.storageId")).toBe(storageId)

  await page.close()
  const other = await context.newPage()
  forwardBrowserProblems(other, "other tab")
  await other.goto("/")
  await expect(home(other)).toBeVisible({ timeout: 180_000 })
  await expect(signInPrompt(other)).toHaveCount(0)

  await logOut(other)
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

  await logOut(page)
  for (const version of ["999998", "999999"]) {
    expect(await other(version)).toEqual({ "obsidion.other-sid.contacts": "[]" })
  }
})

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

  await releaseWalletStores(page)
  await page.goto("/enter")
  await continueSignIn(page, 120_000)
  await expect(home(page)).toBeVisible({ timeout: 180_000 })
  const identity = JSON.parse((await readWalletKey(page, "webwallet.identity"))!) as {
    address: string
  }
  expect(identity.address).toBe(address)
})
