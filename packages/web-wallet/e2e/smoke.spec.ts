import { expect, test } from "@playwright/test"
import { collectPageErrors } from "./helpers"

// Wallet routes require a passkey breadcrumb AND a claimed identity (App.tsx
// gate) — seed both so "/" renders the wallet home and exercises the full PXE
// boot.
const SEEDED_STORAGE = {
  "webwallet.identity": { handle: "smoketest", address: "0x0", claimedAt: 0 },
  obsidion_web_passkey_identity_map: {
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
  test.setTimeout(420_000)
  const errors = collectPageErrors(page)
  await page.addInitScript((seed) => {
    for (const [key, value] of Object.entries(seed)) {
      localStorage.setItem(key, JSON.stringify(value))
    }
  }, SEEDED_STORAGE)
  await page.goto("/")
  await expect(page.getByText("Total balance")).toBeVisible({ timeout: 360_000 })
  await expect(page.getByText("@smoketest")).toBeVisible()
  expect(errors).toEqual([])
})

test("visiting the wallet without an identity redirects to the claim page", async ({ page }) => {
  await page.goto("/")
  await expect(page).toHaveURL(/\/claim$/)
  await expect(page.getByRole("button", { name: /Sign up with/ })).toBeVisible({ timeout: 15_000 })
})

test("a passkey without a completed claim also redirects to the claim page", async ({ page }) => {
  await page.addInitScript((map) => {
    localStorage.setItem("obsidion_web_passkey_identity_map", JSON.stringify(map))
  }, SEEDED_STORAGE.obsidion_web_passkey_identity_map)
  await page.goto("/")
  await expect(page).toHaveURL(/\/claim$/)
})

test("claim landing renders without waiting for the PXE", async ({ page }) => {
  await page.goto("/claim/smoketest")
  await expect(page.getByText("is yours to claim")).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole("button", { name: /Sign up with/ })).toBeVisible()
})
