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

test("onboarding: passkey → deposit-funded claim → home", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT)
  const handle = suiteHandle("pw")
  const authenticator = await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)

  await onboard(page, handle, FLOW_TIMEOUT)
  await expect(shownTag(page, handle)).toBeVisible()

  await wipeBrowserData(context, page)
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
  await page.goto("/")
  await expect(page.getByTestId("create-wallet")).toBeVisible({
    timeout: 180_000,
  })
  await expect(page).toHaveURL(/\/claim$/)
  const signedBefore = await assertionCount(authenticator)
  await releaseWalletStores(page)
  await page.goto("/enter")
  await continueSignIn(page, 180_000)
  await afterOnePrompt(page, homeScreen(page), 180_000)
  expect((await assertionCount(authenticator)) - signedBefore).toBe(1)
  await expect(shownTag(page, handle)).toBeVisible()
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
