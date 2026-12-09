import { FIRST_LOAD_MS } from "../support/onboarding"
import { expect, test } from "../support/test"
import {
  continueSignIn,
  collectPageErrors,
  profileRollupVersion,
  walletEntries,
  walletStorageKeys,
} from "../support/browser"

// An active session, passkey breadcrumb and claimed identity, enough to reach the PXE boot. With no
// AccountStorage record, the unlock gate routes to /enter once the PXE is up.
const IDENTITY = { handle: "smoketest", address: "0x0", claimedAt: 0 }
// The adapter namespace ("obsidion.") — WebPasskeyIdentityMap reads through it.
const IDENTITY_MAP_KEY = "obsidion.obsidion_web_passkey_identity_map"
const IDENTITY_MAP = {
  version: 1,
  entries: {
    seeded: {
      credentialId: "seeded",
      l2Address: "0x0",
      pubkey: "",
      prfSlot: "first",
      isMskRoot: true,
      rpId: "localhost",
      createdAt: 0,
    },
  },
}
const SESSION: Record<string, string> = {
  "webwallet.identity": JSON.stringify(IDENTITY),
  [IDENTITY_MAP_KEY]: JSON.stringify(IDENTITY_MAP),
  // Session pointers are raw strings; startup clears identities without them.
  "webwallet.credentialId": "seeded",
  "webwallet.storageId": "smoke-storage",
}

test("home boots the PXE against the local stack with no console errors", async ({ page }) => {
  test.setTimeout(180_000)
  const errors = collectPageErrors(page)
  await page.addInitScript((seed) => {
    window.__zkmWalletSeed = seed
  }, SESSION)
  // Pin the passkey prompt open — headless Chromium has no authenticator, and an instant
  // rejection would bounce /enter back to /claim before the boot could be observed.
  await page.addInitScript(() => {
    // Non-configurable, so the page's lock leaves the stand-in where it is.
    Object.defineProperty(navigator.credentials, "get", { value: () => new Promise(() => {}) })
  })
  await page.goto("/")
  // A seeded identity with no recoverable account lands on /enter, which only
  // renders once the PXE is up (AccountGate) — the boot is what's asserted.
  await continueSignIn(page, 120_000)
  await expect(page.getByTestId("enter-passkey")).toBeVisible({ timeout: 120_000 })
  await expect(page).toHaveURL(/\/enter$/)
  expect(errors).toEqual([])
  expect(await walletStorageKeys(page)).toEqual(
    expect.arrayContaining(["webwallet.identity", "webwallet.credentialId"]),
  )
})

// A browser that last ran a build keeping wallet state in localStorage: its session, cached key
// included, at the top level, in this rollup's partition and in another's. None of it is read, and
// the boot removes it, with an older build's Google sign-in relay; device and third-party keys
// stay.
test("old wallet keys in localStorage are removed at boot and never read", async ({
  page,
  request,
}) => {
  const rollup = await profileRollupVersion(request)
  const cachedKey = JSON.stringify({
    v: 1,
    storageId: "smoke-storage",
    credentialId: "seeded",
    msk: `0x${"11".repeat(32)}`,
  })
  const old: Record<string, string> = {
    [`rollup.${rollup}.obsidion.smoke-storage.sentinel`]: "old",
    [`zkm_wallet_imported.${rollup}`]: "done",
    "wagmi.store": "{}",
  }
  for (const prefix of ["", `rollup.${rollup}.`, "rollup.999."]) {
    for (const [key, value] of Object.entries(SESSION)) old[`${prefix}${key}`] = value
    old[`${prefix}webwallet.msk`] = cachedKey
  }
  old[`rollup.${rollup}.obsidion-google-callback-alive:s`] = "0"
  const kept = {
    "webwallet.hide-balances": "true",
    "rk-recent": "third-party",
  }
  await page.addInitScript(
    (seed) => {
      if (sessionStorage.getItem("zkm-e2e-seeded")) return
      sessionStorage.setItem("zkm-e2e-seeded", "1")
      for (const [key, value] of Object.entries(seed)) localStorage.setItem(key, value)
    },
    { ...old, ...kept },
  )
  await page.goto("/")
  await expect(page).toHaveURL(/\/claim$/)
  await expect(page.getByTestId("create-wallet")).toBeVisible({ timeout: FIRST_LOAD_MS })

  const stored = () => page.evaluate(() => Object.fromEntries(Object.entries(localStorage)))
  await expect
    .poll(async () => {
      const now = await stored()
      return Object.keys(old).filter((key) => key in now)
    })
    .toEqual([])
  const after = await stored()
  for (const [key, value] of Object.entries(kept)) expect(after[key], key).toBe(value)
  const entries = await walletEntries(page)
  const imported = [...Object.keys(SESSION), "webwallet.msk", "obsidion.smoke-storage.sentinel"]
  expect(imported.filter((key) => key in entries)).toEqual([])
})

test("visiting the wallet without an identity redirects to the claim page", async ({ page }) => {
  await page.goto("/")
  await expect(page).toHaveURL(/\/claim$/)
  await expect(page.getByTestId("create-wallet")).toBeVisible({ timeout: FIRST_LOAD_MS })
})

test("a passkey without a completed claim also redirects to the claim page", async ({ page }) => {
  await page.addInitScript(
    (seed) => {
      window.__zkmWalletSeed = seed
    },
    { [IDENTITY_MAP_KEY]: SESSION[IDENTITY_MAP_KEY] },
  )
  await page.goto("/")
  await expect(page).toHaveURL(/\/claim$/)
})

test("claim landing renders without waiting for the PXE", async ({ page }) => {
  await page.goto("/claim/smoketest")
  await expect(page.getByRole("heading", { name: "You're in!" })).toBeVisible({
    timeout: FIRST_LOAD_MS,
  })
  // The claim-link handle prefills the input, so the valid check and the CTA are live.
  await expect(page.getByTestId("handle-valid-check")).toBeVisible()
  await expect(page.getByTestId("unlock-access")).toBeEnabled()
})
