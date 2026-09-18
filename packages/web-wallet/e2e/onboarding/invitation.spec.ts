import { suiteHandle } from "../../../../scripts/e2e/suite-client"
import { expect, test } from "@playwright/test"
import { continuePastPhoneSteps } from "../support/browser"
import { expectRegistrationSheet } from "../support/onboarding"

// Invitation-page states (ULT-667) that the full onboarding flow doesn't exercise:
// validation gating, the error state, the log-in route, and the no-passkey branch.
// None of these need the chain, but /claim sits behind the PXE gate like everything else.

test("invitation page gates Unlock access on a valid handle", async ({ page }) => {
  await page.goto("/claim")
  await expect(page.getByRole("heading", { name: "You're in!" })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText("EARLY ACCESS")).toBeVisible()

  const input = page.getByRole("textbox", { name: "Your handle" })
  const unlock = page.getByTestId("unlock-access")
  await expect(page.getByText("Create your zk.money account")).toBeVisible()
  await expect(unlock).toBeDisabled()

  // Invalid handle: inline error, no silent failure, still gated.
  await input.fill("not a handle!")
  // tagError names the one rule the tag broke; a space and a "!" break the charset rule.
  await expect(page.getByText("Letters, numbers and hyphens only")).toBeVisible()
  await expect(unlock).toBeDisabled()

  // Valid handle: green check, enabled CTA, typed-state subhead.
  await input.fill("honktheg00se")
  await expect(page.getByTestId("handle-valid-check")).toBeVisible()
  await expect(unlock).toBeEnabled()
  await expect(page.getByText("Start interacting with zk.money")).toBeVisible()
})

test("Log in opens the passkey prompt on /enter; cancelling returns to /claim", async ({
  page,
}) => {
  // Pin the native prompt open: headless Chromium has no authenticator, so an unstubbed
  // credentials.get() rejects at once and /enter would bounce back before it could be observed.
  await page.addInitScript(() => {
    navigator.credentials.get = () => new Promise(() => {})
  })
  await page.goto("/claim")
  await expect(page.getByRole("heading", { name: "You're in!" })).toBeVisible({ timeout: 15_000 })
  await page.getByRole("button", { name: "Log in" }).click()
  await expect(page).toHaveURL(/\/enter$/)
  await continuePastPhoneSteps(page, 120_000)
  await expect(page.getByTestId("enter-passkey")).toBeVisible({ timeout: 120_000 })
  await page.getByRole("button", { name: "Cancel sign-in" }).click()
  await expect(page).toHaveURL(/\/claim$/)
})

test("a browser without passkey support is detected and explained", async ({ page }) => {
  // Simulate a WebAuthn-less browser before the app boots.
  await page.addInitScript(() => {
    // @ts-expect-error deliberate capability removal
    delete window.PublicKeyCredential
  })
  const handle = suiteHandle("np")
  await page.goto(`/claim/${handle}`)
  await expect(page.getByRole("heading", { name: "You're in!" })).toBeVisible({ timeout: 15_000 })
  // Unlock access adopts the typed handle directly and opens the deposit terms, where the
  // ceremony would start — so that is where the capability check has to bite.
  await page.getByTestId("unlock-access").click()
  await expectRegistrationSheet(page, handle)
  await expect(page.getByText(/This browser doesn't support passkeys/)).toBeVisible()
  await expect(page.getByRole("button", { name: /^Deposit/ })).toBeDisabled()
})
