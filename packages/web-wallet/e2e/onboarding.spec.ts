import { expect, test } from "@playwright/test"
import {
  addVirtualAuthenticator,
  forwardBrowserProblems,
  onboard,
  wipeBrowserData,
} from "./helpers"

// The real-components onboarding flow (test plan §1 exit criterion, first half):
// passkey (PRF) → MSK → L2 account → NameClaim through account-service → the revealed
// registration SIPA is funded on L1 (min deposit + fee) → instant access on the covered
// quote → the relayer's sweep registers the name and the detection tick settles the
// identity. The ClaimFPC subscribe + account setup ride the registration broadcast's
// sponsored batch. account-service runs in test mode (sandbox); everything else is
// live. The stage-by-stage on-chain assertions live in `onboard` (helpers.ts).
const FLOW_TIMEOUT = Number(process.env.E2E_TIMEOUT_MS ?? 2_400_000)

test("onboarding: passkey → deposit-funded claim → home", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT + 420_000)
  const handle = `pw${Date.now().toString(36)}`
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)

  await onboard(page, handle, FLOW_TIMEOUT)
  // The nav shows the claimed handle from the persisted identity.
  await expect(page.getByText(`@${handle}`).first()).toBeVisible()

  // Recovery coda: a browser-data wipe kills the local records but the passkey
  // survives in the authenticator. /enter is passkey-first — the assertion
  // re-derives the MSK (fresh-browser path: pubkey recovered from two
  // assertions) and the claim is reverse-looked-up on the L1 Registry from the
  // predicted account. With no local session to name it, the recovered account
  // lands on the "Confirm by typing your @tag" modal, which names the claim
  // (the chain stores only its hash).
  await wipeBrowserData(context, page)
  // The identity is gone, so the wallet route bounces to /claim — a redirect the guard only reaches
  // once the PXE is up, which is why the wipe above has to leave a clean store behind it.
  await page.goto("/")
  const retry = page.getByRole("button", { name: "Retry" })
  const signUp = page.getByRole("button", { name: /Unlock access/ })
  for (let i = 0; i < 5 && !(await signUp.isVisible()); i++) {
    await expect(signUp.or(retry)).toBeVisible({ timeout: 120_000 })
    if (await retry.isVisible()) await retry.click({ timeout: 5_000 }).catch(() => {})
  }
  await expect(page).toHaveURL(/\/claim$/)
  await page.goto("/enter")
  // /enter fires the passkey prompt itself. A clean store boots first time; the Retry lane stays
  // for the ordinary flakes (a slow node, a sequencer hiccup) that the app surfaces the same way.
  const accountFound = page.getByRole("textbox", { name: "Your tag" })
  for (let i = 0; i < 5 && !(await accountFound.isVisible()); i++) {
    await expect(accountFound.or(retry)).toBeVisible({ timeout: 600_000 })
    if (await retry.isVisible()) await retry.click({ timeout: 5_000 }).catch(() => {})
  }
  await accountFound.fill(handle)
  await page.getByRole("button", { name: "Login" }).click()
  await expect(page.getByText("Balance", { exact: true })).toBeVisible({ timeout: 600_000 })
  await expect(page.getByText(`@${handle}`).first()).toBeVisible()
})
