import { expect, test } from "../support/test"
import {
  addVirtualAuthenticator,
  continuePastPhoneSteps,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  readWalletKey,
} from "../support/browser"
import { FIRST_LOAD_MS, passReadyCard, pendingRegistrationRecord } from "../support/onboarding"

const DRAWN_TAG = /^[a-z]{3,7}-[a-z]{3,7}$/

test("a fresh visitor enters on a drawn tag after one passkey prompt", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  const { cdp, authenticatorId } = await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)

  await page.goto("/claim")
  await expect(page.getByRole("heading", { name: "Money that moves privately" })).toBeVisible({
    timeout: FIRST_LOAD_MS,
  })
  await page.getByTestId("create-wallet").click()
  // Adding the passkey keeps the drawn tag shown in the card's header.
  await page.getByTestId("activation-create-passkey").click()
  await continuePastPhoneSteps(page)
  await passReadyCard(page)
  // The unfunded tag holds Home on its activation card.
  await expect(page.getByTestId("activation-home")).toBeVisible({ timeout: 180_000 })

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
