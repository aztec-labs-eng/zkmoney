import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "@playwright/test"
import {
  addVirtualAuthenticator,
  afterOnePrompt,
  assertionCount,
  continueSignIn,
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
// the NameClaim and which carries the broadcast alone. The sponsored rail's subscribe waits for
// the first sponsored flow, which this spec never reaches. account-service runs in test mode
// (sandbox); everything else is live. The stage-by-stage on-chain assertions live in `onboard`
// (support/onboarding.ts).
test("onboarding: passkey → deposit-funded claim → home", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT)
  const handle = suiteHandle("pw")
  const authenticator = await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)

  await onboard(page, handle, FLOW_TIMEOUT)
  // The nav shows the claimed handle from the persisted identity.
  await expect(page.getByText(`@${handle}`).first()).toBeVisible()

  // Recovery coda: a browser-data wipe kills the local records but the passkey
  // survives in the authenticator. /enter is passkey-first — one assertion yields the
  // two master-key candidates and the signature's two candidate public keys; the L1
  // account registration deployed names which key it installed, and only then are the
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
  await continueSignIn(page, 180_000)
  // The confirm step's field: the sign-in screen that precedes the prompt has one by the same name.
  const accountFound = page.getByTestId("confirm-tag").getByRole("textbox", { name: "Your tag" })
  await afterOnePrompt(page, accountFound, 180_000)
  // A registered account costs the passkey exactly one signature to sign in.
  expect((await assertionCount(authenticator)) - signedBefore).toBe(1)
  await accountFound.fill(handle)
  await page.getByRole("button", { name: "Login" }).click()
  await expect(page.getByText("Balance", { exact: true })).toBeVisible({ timeout: 180_000 })
  await expect(page.getByText(`@${handle}`).first()).toBeVisible()
})
