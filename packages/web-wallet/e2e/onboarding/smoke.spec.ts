import { expect, test } from "@playwright/test"
import { continueSignIn, collectPageErrors, walletStorageKeys } from "../support/browser"

// Seed an active session, passkey breadcrumb and claimed identity to reach the PXE boot. The seeds
// sit at the top level, where a build without rollup partitions left them; boot adopts them.
// With no AccountStorage record, the unlock gate routes to /enter once the PXE is up.
const SEEDED_STORAGE = {
  "webwallet.identity": { handle: "smoketest", address: "0x0", claimedAt: 0 },
  // The adapter namespace ("obsidion.") — WebPasskeyIdentityMap reads through it.
  "obsidion.obsidion_web_passkey_identity_map": {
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
  },
}

test("home boots the PXE against the local stack with no console errors", async ({ page }) => {
  test.setTimeout(180_000)
  const errors = collectPageErrors(page)
  await page.addInitScript((seed) => {
    for (const [key, value] of Object.entries(seed)) {
      localStorage.setItem(key, JSON.stringify(value))
    }
    // Session pointers are raw strings; startup clears identities without them.
    localStorage.setItem("webwallet.credentialId", "seeded")
    localStorage.setItem("webwallet.storageId", "smoke-storage")
  }, SEEDED_STORAGE)
  // Pin the passkey prompt open — headless Chromium has no authenticator, and an instant
  // rejection would bounce /enter back to /claim before the boot could be observed.
  await page.addInitScript(() => {
    navigator.credentials.get = () => new Promise(() => {})
  })
  await page.goto("/")
  // A seeded identity with no recoverable account lands on /enter, which only
  // renders once the PXE is up (AccountGate) — the boot is what's asserted.
  await continueSignIn(page, 120_000)
  await expect(page.getByTestId("enter-passkey")).toBeVisible({ timeout: 120_000 })
  await expect(page).toHaveURL(/\/enter$/)
  expect(errors).toEqual([])
  const adopted = await walletStorageKeys(page)
  expect(adopted).toEqual(expect.arrayContaining(["webwallet.identity", "webwallet.credentialId"]))
  expect(
    await page.evaluate(
      (keys) => keys.map((k) => localStorage.getItem(k)),
      ["webwallet.identity", "webwallet.credentialId", "webwallet.storageId"],
    ),
  ).toEqual([null, null, null])
})

test("another rollup's records do not count as this rollup's identity", async ({ page }) => {
  // A complete session, cached key included, that belongs to rollup 999 alone.
  const foreign: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(SEEDED_STORAGE).map(([key, value]) => [
        `rollup.999.${key}`,
        JSON.stringify(value),
      ]),
    ),
    "rollup.999.webwallet.credentialId": "seeded",
    "rollup.999.webwallet.storageId": "smoke-storage",
    "rollup.999.webwallet.msk": JSON.stringify({
      v: 1,
      storageId: "smoke-storage",
      credentialId: "seeded",
      msk: `0x${"11".repeat(32)}`,
    }),
  }
  await page.addInitScript((seed) => {
    for (const [key, value] of Object.entries(seed)) localStorage.setItem(key, value)
  }, foreign)
  await page.goto("/")
  await expect(page).toHaveURL(/\/claim$/)
  await expect(page.getByTestId("unlock-access")).toBeVisible({ timeout: 15_000 })
  const entries = await page.evaluate(() =>
    Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])),
  )
  // The foreign partition is exactly what was seeded, none of it was adopted into the active one,
  // and no wallet key sits at the top level except the device keys (third-party keys such as
  // RainbowKit's and AppKit's live there too and are not the wallet's).
  expect(
    Object.fromEntries(Object.entries(entries).filter(([k]) => k.startsWith("rollup.999."))),
  ).toEqual(foreign)
  const seeded = Object.keys(foreign).map((k) => k.slice("rollup.999.".length))
  expect((await walletStorageKeys(page)).filter((k) => seeded.includes(k))).toEqual([])
  const wallet = /^(webwallet\.|obsidion\.|obsidion-google-callback)/
  const device = /^(zkm_|webwallet\.(hide-|passkeyEnv$|handoff$))/
  expect(Object.keys(entries).filter((k) => wallet.test(k) && !device.test(k))).toEqual([])
})

test("visiting the wallet without an identity redirects to the claim page", async ({ page }) => {
  await page.goto("/")
  await expect(page).toHaveURL(/\/claim$/)
  await expect(page.getByTestId("unlock-access")).toBeVisible({ timeout: 15_000 })
})

test("a passkey without a completed claim also redirects to the claim page", async ({ page }) => {
  await page.addInitScript((map) => {
    localStorage.setItem("obsidion.obsidion_web_passkey_identity_map", JSON.stringify(map))
  }, SEEDED_STORAGE["obsidion.obsidion_web_passkey_identity_map"])
  await page.goto("/")
  await expect(page).toHaveURL(/\/claim$/)
})

test("claim landing renders without waiting for the PXE", async ({ page }) => {
  await page.goto("/claim/smoketest")
  await expect(page.getByRole("heading", { name: "You're in!" })).toBeVisible({ timeout: 15_000 })
  // The claim-link handle prefills the input, so the valid check and the CTA are live.
  await expect(page.getByTestId("handle-valid-check")).toBeVisible()
  await expect(page.getByTestId("unlock-access")).toBeEnabled()
})
