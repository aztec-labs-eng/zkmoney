import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "../support/test"
import { CHAIN_POLL, mineBlocks } from "../support/chain"
import {
  addVirtualAuthenticator,
  continuePastPhoneSteps,
  forwardBrowserProblems,
  FLOW_TIMEOUT,
} from "../support/browser"
import {
  expectRegistrationSheet,
  FIRST_LOAD_MS,
  isIdentitySettled,
  passReadyCard,
  pendingRegistrationRecord,
  storedRegistrationTerms,
} from "../support/onboarding"
import { erc20Balance } from "../support/l1"
import { fundLinkSipa } from "../support/linkSipa"
import { pollBalance } from "../support/wallet"

const LINK_AMOUNT = 10n * 10n ** 18n

// A funder pays a link on L1. A visitor with no account opens it and signs up: the link's ticket
// prices the tag, and the registration's own broadcast makes the link pay the registration
// address. Nobody deposits, and what the tag did not cost reaches the balance.
test("link SIPA: a visitor signs up on the link's ticket and keeps the rest", async ({
  context,
  page,
}) => {
  test.setTimeout(2 * FLOW_TIMEOUT)
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page, "visitor")
  const funded = await fundLinkSipa(LINK_AMOUNT)
  const handle = suiteHandle("lsv")

  await page.goto(funded.path)
  await expect(page.getByTestId("link-sipa-amount")).toHaveText("$10.00", {
    timeout: FIRST_LOAD_MS,
  })
  await page.getByTestId("link-sipa-create").click()

  await page.getByTestId("invite-tag-field").fill(handle)
  await page.getByTestId("unlock-access").click()
  await expectRegistrationSheet(page, handle)
  // The terms name the link's split, and ask for no deposit.
  await expect(page.getByTestId("registration-sheet")).toContainText(
    "Your paylink pays $0.50 for your tag. The other $9.50 goes to your balance.",
  )
  await expect(page.getByRole("button", { name: /^Deposit/ })).toHaveCount(0)
  await page.getByRole("button", { name: "Create account with passkey" }).click()
  await continuePastPhoneSteps(page)
  await passReadyCard(page)

  // The link's ticket priced the claim: the ticket fee, and no minimum deposit.
  const terms = await storedRegistrationTerms(page, 180_000)
  expect(terms).toMatchObject({ fee: (5n * 10n ** 17n).toString(), minDeposit: "0" })

  // The address is broadcast with no tap, and the same batch has the link pay it.
  await expect
    .poll(async () => (await pendingRegistrationRecord(page))?.broadcast, { timeout: 180_000 })
    .toBe(true)
  await expect
    .poll(
      async () => {
        await mineBlocks(1)
        return erc20Balance(funded.address)
      },
      { timeout: 300_000, intervals: [5_000] },
    )
    .toBe(0n)

  // The relayer sweeps the address: the tag registers, and the rest of the link is the balance.
  await expect
    .poll(async () => {
      await mineBlocks(1)
      return isIdentitySettled(page)
    }, CHAIN_POLL)
    .toBe(true)
  expect((await pendingRegistrationRecord(page))?.phase).toBe("confirmed")
  await pollBalance(page, 300_000).toBe(9.5)
})
