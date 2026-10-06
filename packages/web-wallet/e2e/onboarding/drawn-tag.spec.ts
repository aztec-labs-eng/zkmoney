import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "@playwright/test"
import {
  addVirtualAuthenticator,
  continuePastPhoneSteps,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  readWalletKey,
} from "../support/browser"
import { fundRegistrationDeposit } from "../support/l1"
import {
  expectRegistrationSheet,
  pendingRegistrationRecord,
  revealedDepositAddress,
} from "../support/onboarding"

const DRAWN_TAG = /^@[a-z]+-[a-z]+-\d\d$/

const identity = async (page: Parameters<typeof readWalletKey>[0]) =>
  JSON.parse((await readWalletKey(page, "webwallet.identity"))!) as {
    handle?: string
    pending?: boolean
  }

// A visitor with nothing on the device: the claim server draws the tag, the terms sheet holds it
// free, and "I'll do this later" enters at once. Home then offers a name of their own while the
// drawn tag's deposit is still owed; choosing one reuses the passkey and replaces the unfunded
// record, and the deposit that follows registers the chosen name.
test("a fresh visitor enters on a drawn tag, then replaces it with their own", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)

  await page.goto("/claim")
  await page.getByTestId("create-wallet").click({ timeout: 15_000 })
  await expect(page.getByRole("heading", { name: "Activate account" })).toBeVisible({
    timeout: 60_000,
  })
  const drawn = (await page.getByText(DRAWN_TAG).first().textContent())!.slice(1)
  await page.getByRole("button", { name: "I'll do this later" }).click()
  await continuePastPhoneSteps(page)
  await expect(page.getByRole("heading", { name: "Help improve zk.money" })).toBeVisible({
    timeout: 180_000,
  })
  await page.getByRole("button", { name: "No thanks" }).click()
  await expect(page.getByText("Balance", { exact: true })).toBeVisible({ timeout: FLOW_TIMEOUT })
  expect(await identity(page)).toMatchObject({ handle: drawn, pending: true })

  const card = page.getByTestId("drawn-tag-prompt")
  await expect(card).toBeVisible()
  await expect(card).toContainText(`@${drawn} was picked for you`)
  await page.getByTestId("drawn-tag-choose").click()
  await expect(page).toHaveURL(/\/claim\?pick=1$/)
  await expect(page.getByRole("heading", { name: "Choose your tag" })).toBeVisible({
    timeout: 15_000,
  })

  const own = suiteHandle("own")
  await page.getByRole("textbox", { name: "Your tag" }).fill(own)
  await expect(page.getByTestId("handle-valid-check")).toBeVisible()
  await page.getByTestId("unlock-access").click()
  await expectRegistrationSheet(page, own)
  await page.getByRole("button", { name: /^Deposit/ }).click()
  // The existing passkey is asserted, not minted; a laptop still holds at the phone steps.
  await page
    .getByTestId("phone-steps-continue")
    .click({ timeout: 30_000 })
    .catch(() => {})
  const depositAddress = await revealedDepositAddress(page)
  expect((await pendingRegistrationRecord(page))?.tag).toBe(own)
  // The drawn address was never shown, so the one-shot broadcast is this address's to spend.
  await expect
    .poll(async () => (await pendingRegistrationRecord(page))?.broadcast, { timeout: 180_000 })
    .toBe(true)
  await fundRegistrationDeposit(depositAddress)
  await expect(page.getByText("Balance", { exact: true })).toBeVisible({ timeout: FLOW_TIMEOUT })
  expect((await identity(page)).handle).toBe(own)
  await expect(page.getByTestId("drawn-tag-prompt")).toHaveCount(0)
})
