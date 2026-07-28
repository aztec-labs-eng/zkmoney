import { expect, test } from "@playwright/test"
import { addVirtualAuthenticator } from "./helpers"

// The real-components onboarding flow (test plan §1 exit criterion, first half):
// passkey (PRF) → MSK → L2 account → gasless L1 NameClaim through account-service
// → ClaimFPC subscribe_with_name_claim carrying the sponsored account setup —
// proven in-browser when the build has the prover on (VITE_PROVER_ENABLED).
// The X session is stubbed (backend layer pending); everything else is live.
//
// Each stage transition is itself the on-chain assertion: the passkey step is
// only reached after a live Registry claim-status read, and the email step is
// only reached after runOxideRegistration polls the Registry and confirms the
// name resolves to the derived account on L1 — the flow cannot advance past a
// claim that didn't land. Reaching the wallet home proves the sponsored
// ClaimFPC tx mined.
const FLOW_TIMEOUT = Number(process.env.E2E_TIMEOUT_MS ?? 2_400_000)

test("onboarding: passkey → L1 claim → ClaimFPC sponsored setup", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT + 420_000)
  const handle = `pw${Date.now().toString(36)}`
  await addVirtualAuthenticator(context, page)

  await page.goto(`/claim/${handle}`)
  await expect(page.getByText("is yours to claim")).toBeVisible({ timeout: 15_000 })

  // Stub X session adopts the handle; claim status is a real Registry read.
  await page.getByRole("button", { name: /Sign up with/ }).click()
  await expect(page.getByText(`Secure @${handle}`)).toBeVisible({ timeout: 30_000 })

  // Real ceremony + gasless L1 claim (waits on PXE boot when it is still coming
  // up). Reaching the email step means runOxideRegistration confirmed the claim
  // resolves on L1.
  await page.getByRole("button", { name: "Create passkey" }).click()
  await expect(page.getByText("Stay in the loop")).toBeVisible({ timeout: 600_000 })

  await page.getByRole("button", { name: "Skip for now" }).click()
  await expect(page.getByText("Setting up your account")).toBeVisible({ timeout: 15_000 })

  // The sponsored setup: sync + in-browser WASM proving (build-only when the
  // prover is off). Landing on the wallet home means the tx mined; the nav
  // shows the claimed handle from the persisted identity.
  await expect(page.getByText("Total balance")).toBeVisible({ timeout: FLOW_TIMEOUT })
  await expect(page.getByText(`@${handle}`)).toBeVisible()

  // Recovery coda: a browser-data wipe kills the local records but the passkey
  // survives in the authenticator. /enter is passkey-first — the assertion
  // re-derives the MSK (fresh-browser path: pubkey recovered from two
  // assertions) and the claim is reverse-looked-up on the L1 Registry from the
  // predicted account. With no local session to name it, the recovered account
  // lands on the "Account found" confirm step, where the tag is typed to finish
  // (the chain stores only its hash).
  await page.evaluate(() => localStorage.clear())
  await page.goto("/")
  await expect(page).toHaveURL(/\/claim$/)
  await page.goto("/enter")
  await page.getByRole("button", { name: "Continue with passkey" }).click()
  await expect(page.getByRole("heading", { name: "Account found" })).toBeVisible({
    timeout: 600_000,
  })
  await page.getByRole("textbox", { name: "Your @tag" }).fill(handle)
  await page.getByRole("button", { name: "Confirm" }).click()
  await expect(page.getByText("Total balance")).toBeVisible({ timeout: 600_000 })
  await expect(page.getByText(`@${handle}`)).toBeVisible()
})
