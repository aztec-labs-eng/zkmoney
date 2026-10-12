import { expect, test } from "@playwright/test"
import {
  addVirtualAuthenticator,
  continuePastPhoneSteps,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  readWalletKey,
} from "../support/browser"
import { pendingRegistrationRecord } from "../support/onboarding"

const DRAWN_TAG = /^[a-z]{3,7}-[a-z]{3,7}$/

test("a fresh visitor enters on a drawn tag after one passkey prompt", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  const { cdp, authenticatorId } = await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)

  await page.goto("/claim")
  await expect(page.getByRole("heading", { name: "Your money, private by default" })).toBeVisible({
    timeout: 15_000,
  })
  await expect(page.getByTestId("have-wallet")).toHaveText("I already have a wallet")
  await page.getByTestId("create-wallet").click()
  // The passkey is named after the tag the visitor settles on, so it waits for the choice.
  await page.getByTestId("keep-drawn-tag").click()
  await continuePastPhoneSteps(page)
  await expect(page.getByText("Balance", { exact: true })).toBeVisible({ timeout: FLOW_TIMEOUT })

  const identity = JSON.parse((await readWalletKey(page, "webwallet.identity"))!) as {
    handle?: string
    pending?: boolean
  }
  expect(identity.handle).toMatch(DRAWN_TAG)
  expect(identity.pending).toBe(true)
  expect((await pendingRegistrationRecord(page))?.tag).toBe(identity.handle)
  const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId })
  expect(credentials).toHaveLength(1)
})
