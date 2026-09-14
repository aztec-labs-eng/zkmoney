import { expect, test } from "@playwright/test"
import {
  addVirtualAuthenticator,
  afterApprovingAgain,
  assertionCount,
  continuePastPhoneSteps,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  wipeBrowserData,
} from "../support/browser"
import { onboard } from "../support/onboarding"

// The real-components onboarding flow (test plan §1 exit criterion, first half):
// passkey (PRF) → MSK → L2 account → NameClaim through account-service → the revealed
// registration SIPA is funded on L1 (min deposit + fee) → instant access on the covered
// quote → the relayer's sweep registers the name and the detection tick settles the
// identity. The broadcast rides the one-shot `registration-broadcast` rail, whose gate is
// the NameClaim; it is the account's first sponsored batch, so it carries the account setup
// too. The sponsored rail's subscribe waits for the first sponsored flow, which this spec
// never reaches. account-service runs in test mode (sandbox); everything else is live. The
// stage-by-stage on-chain assertions live in `onboard` (support/onboarding.ts).
test("onboarding: passkey → deposit-funded claim → home", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT)
  const handle = `pw${Date.now().toString(36)}`
  const authenticator = await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)

  await onboard(page, handle, FLOW_TIMEOUT)
  // The nav shows the claimed handle from the persisted identity.
  await expect(page.getByText(`@${handle}`).first()).toBeVisible()

  // Recovery coda: a browser-data wipe kills the local records but the passkey
  // survives in the authenticator. /enter is passkey-first — one assertion yields the
  // two master-key candidates and the signature's two candidate public keys; with no
  // record to name the key, a second assertion settles it, and only then are the
  // candidates' addresses derived and the claim reverse-looked-up on the L1 Registry
  // from the predicted account. With no local session to name it, the recovered account
  // lands on the "Confirm by typing your @tag" modal, which names the claim (the chain
  // stores only its hash).
  await wipeBrowserData(context, page)
  // The identity is gone, so the wallet route bounces to /claim — a redirect the guard only reaches
  // once the PXE is up, which is why the wipe above has to leave a clean store behind it.
  await page.goto("/")
  await expect(page.getByTestId("unlock-access")).toBeVisible({
    timeout: 180_000,
  })
  await expect(page).toHaveURL(/\/claim$/)
  const signedBefore = await assertionCount(authenticator)
  await page.goto("/enter")
  // /enter holds at the phone steps once the PXE is up, then fires the prompt itself; the wipe
  // left a clean store behind it, so the recovered account resolves first time. A "Retry" here is a regression, not weather.
  await continuePastPhoneSteps(page, 180_000)
  const accountFound = page.getByRole("textbox", { name: "Your tag" })
  await afterApprovingAgain(page, accountFound, 180_000)
  // A browser with no record of the passkey costs it exactly two signatures to sign in.
  expect((await assertionCount(authenticator)) - signedBefore).toBe(2)
  await accountFound.fill(handle)
  await page.getByRole("button", { name: "Login" }).click()
  await expect(page.getByText("Balance", { exact: true })).toBeVisible({ timeout: 180_000 })
  await expect(page.getByText(`@${handle}`).first()).toBeVisible()
})
