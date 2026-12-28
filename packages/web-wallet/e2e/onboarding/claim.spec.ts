import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "../support/test"
import {
  addVirtualAuthenticator,
  afterOnePrompt,
  assertionCount,
  continueSignIn,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  releaseWalletStores,
  wipeBrowserData,
} from "../support/browser"
import { onboard } from "../support/onboarding"
import { interceptEvents } from "../support/telemetry"
import { homeScreen, shownTag } from "../support/wallet"

// The real-components onboarding flow (test plan §1 exit criterion, first half):
// passkey (PRF) → MSK → L2 account → NameClaim through account-service → the revealed
// registration SIPA is funded on L1 (min deposit + fee) → instant access on the covered
// quote → the relayer's sweep registers the name and the detection tick settles the
// identity. The NameClaim opens the `registration` rail, which pays for the address's first
// broadcast. account-service's receipt for the deposit opens the `registrationSweep` rail, which
// pays for the request of the sweep. The `registered` rail's subscribe waits for the first
// sponsored flow, which this spec never reaches. account-service runs in test mode (sandbox);
// everything else is live. The stage-by-stage on-chain assertions live in `onboard`
// (support/onboarding.ts).
test("onboarding: passkey → deposit-funded claim → home", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT)
  const handle = suiteHandle("pw")
  const authenticator = await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)

  await onboard(page, handle, FLOW_TIMEOUT)
  // The nav shows the claimed handle from the persisted identity.
  await expect(shownTag(page, handle)).toBeVisible()

  // Recovery coda: a browser-data wipe kills the local records but the passkey
  // survives in the authenticator. /enter is passkey-first — one assertion yields the
  // two master-key candidates and the signature's two candidate public keys; the L1
  // account registration deployed names which key it installed, and only then are the
  // candidates' addresses derived and the claim reverse-looked-up on the L1 Registry
  // from the predicted account. With no local session to name it, the tag the passkey's
  // user handle carries names the claim (the chain stores only its hash), so the sign-in
  // lands home with nothing typed.
  await wipeBrowserData(context, page)
  // The wipe took the consent answer with the records, and the sign-in below has to report: the
  // answer alone is seeded back, so the recovery still starts from nothing.
  await page.addInitScript(() => {
    window.__zkmWalletSeed = {
      ...window.__zkmWalletSeed,
      "obsidion.obsidion_config:analyticsConsent": "true",
    }
  })
  const posted: Record<string, unknown>[] = []
  await interceptEvents(page, (method, body) => {
    if (method === "POST") posted.push(body as Record<string, unknown>)
  })
  // The identity is gone, so the wallet route bounces to /claim — a redirect the guard only reaches
  // once the PXE is up, which is why the wipe above has to leave a clean store behind it.
  await page.goto("/")
  await expect(page.getByTestId("create-wallet")).toBeVisible({
    timeout: 180_000,
  })
  await expect(page).toHaveURL(/\/claim$/)
  const signedBefore = await assertionCount(authenticator)
  // The /claim page's PXE holds its store; /enter opened before it lets go finds the store held.
  await releaseWalletStores(page)
  await page.goto("/enter")
  // /enter holds at the phone steps once the PXE is up, then fires the prompt itself; the wipe
  // left a clean store behind it, so the recovered account resolves first time. A "Retry" here is a regression, not weather.
  await continueSignIn(page, 180_000)
  await afterOnePrompt(page, homeScreen(page), 180_000)
  // A registered account costs the passkey exactly one signature to sign in.
  expect((await assertionCount(authenticator)) - signedBefore).toBe(1)
  await expect(shownTag(page, handle)).toBeVisible()
  // The passkey the e2e build made under suppressed steering claims no context, and the sign-in's
  // row says so.
  const signIn = () =>
    posted.find((e) => {
      const props = (e.props ?? {}) as Record<string, unknown>
      return (
        e.event === "passkey_ceremony" &&
        e.platform === "web" &&
        props.flow === "enter" &&
        props.ceremony === "sign_in"
      )
    })
  await expect.poll(signIn).toBeTruthy()
  expect(signIn()).toMatchObject({ props: { outcome: "succeeded", made_on: "unknown" } })
})
