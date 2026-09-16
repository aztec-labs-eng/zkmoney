import { expect, test } from "@playwright/test"
import { collectPageErrors, continuePastPhoneSteps } from "../support/browser"

// Seed an active session, passkey breadcrumb and claimed identity to reach the PXE boot.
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
  await continuePastPhoneSteps(page, 120_000)
  await expect(page.getByTestId("enter-passkey")).toBeVisible({ timeout: 120_000 })
  await expect(page).toHaveURL(/\/enter$/)
  expect(errors).toEqual([])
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
