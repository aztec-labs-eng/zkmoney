import { expect, test } from "@playwright/test"

// Invitation-page states (ULT-667) that the full onboarding flow doesn't exercise:
// validation gating, the error state, the log-in route, and the no-passkey branch.
// None of these need the chain, but /claim sits behind the PXE gate like everything else.

test("invitation page gates Unlock access on a valid handle", async ({ page }) => {
  await page.goto("/claim")
  await page.getByRole("button", { name: "No thanks" }).click()
  await expect(page.getByRole("heading", { name: "You're in!" })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText("EARLY ACCESS")).toBeVisible()

  const input = page.getByRole("textbox", { name: "Your X handle" })
  const unlock = page.getByRole("button", { name: /Unlock access/ })
  await expect(page.getByText("Create your zk.money account")).toBeVisible()
  await expect(unlock).toBeDisabled()

  // Invalid handle: inline error, no silent failure, still gated.
  await input.fill("not a handle!")
  await expect(page.getByText(/That handle can't be used/)).toBeVisible()
  await expect(unlock).toBeDisabled()

  // Valid handle: green check, enabled CTA, typed-state subhead.
  await input.fill("honktheg00se")
  await expect(page.getByTestId("handle-valid-check")).toBeVisible()
  await expect(unlock).toBeEnabled()
  await expect(page.getByText("Start interacting with zk.money")).toBeVisible()
})

test("Log in routes a returning user to passkey sign-in", async ({ page }) => {
  await page.goto("/claim")
  await page.getByRole("button", { name: "No thanks" }).click()
  await page.getByRole("button", { name: "Log in" }).click()
  await expect(page).toHaveURL(/\/enter$/)
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible({
    timeout: 360_000,
  })
})

test("a browser without passkey support is detected and explained", async ({ page }) => {
  // Simulate a WebAuthn-less browser before the app boots.
  await page.addInitScript(() => {
    // @ts-expect-error deliberate capability removal
    delete window.PublicKeyCredential
  })
  const handle = `np${Date.now().toString(36)}`
  await page.goto(`/claim/${handle}`)
  await page.getByRole("button", { name: "No thanks" }).click()
  // Test-mode X session adopts the handle and opens the Create Account modal.
  await page.getByRole("button", { name: /Unlock access/ }).click()
  await expect(page.getByText(`Welcome @${handle}`)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(/This browser doesn't support passkeys/)).toBeVisible()
  await expect(page.getByRole("button", { name: "Create account" })).toBeDisabled()
})
