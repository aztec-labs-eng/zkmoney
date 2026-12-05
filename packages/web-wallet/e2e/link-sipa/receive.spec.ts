import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "../support/test"
import { CHAIN_POLL, mineBlocks } from "../support/chain"
import {
  addVirtualAuthenticator,
  continueSignIn,
  forwardBrowserProblems,
  signInPrompt,
  FLOW_TIMEOUT,
} from "../support/browser"
import { onboard } from "../support/onboarding"
import { erc20Balance } from "../support/l1"
import { fundLinkSipa } from "../support/linkSipa"
import { pollBalance, walletBalance } from "../support/wallet"

const LINK_AMOUNT = 10n * 10n ** 18n

// A funder pays a link on L1. Someone with an account opens it and adds it to their balance: one
// sponsored transaction has the link pay one of the account's own deposit addresses, and the
// relayer sweeps that address as it sweeps any deposit.
test("link SIPA: an account adds the link to its balance", async ({ context, page }) => {
  test.setTimeout(3 * FLOW_TIMEOUT)
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page, "holder")
  await onboard(page, suiteHandle("lsh"), FLOW_TIMEOUT)
  await pollBalance(page).toBeGreaterThan(0)
  const before = await walletBalance(page)

  const funded = await fundLinkSipa(LINK_AMOUNT)
  await page.goto(funded.path)
  // The link's page hands an account on to the wallet, whose gates hold the claim until the
  // account's registration reached L2. That takes blocks.
  await expect(page).toHaveURL(/\/gift\/receive#/)
  const receive = page.getByTestId("link-sipa-receive")
  await expect
    .poll(async () => {
      // A reload whose session kept no key asks for the passkey first.
      if (await signInPrompt(page).first().isVisible()) await continueSignIn(page)
      await mineBlocks(1)
      return receive.isVisible()
    }, CHAIN_POLL)
    .toBe(true)
  await expect(page.getByTestId("link-sipa-amount")).toHaveText("$10.00")
  await receive.click()
  // The claim is one sponsored transaction, done once a block includes it.
  await expect
    .poll(
      async () => {
        await mineBlocks(1)
        return page.getByTestId("link-sipa-started").isVisible()
      },
      { timeout: 420_000, intervals: [3_000] },
    )
    .toBe(true)

  // The relayer runs the link's claim: the link is empty, and its money sits at a deposit address.
  await expect
    .poll(
      async () => {
        await mineBlocks(1)
        return erc20Balance(funded.address)
      },
      { timeout: 300_000, intervals: [5_000] },
    )
    .toBe(0n)

  // The deposit sweep brings it in, less the sweep's fee.
  await page.getByRole("button", { name: "Go to Home" }).click()
  await pollBalance(page, 420_000).toBeGreaterThan(before + 9)
  expect(await walletBalance(page)).toBeLessThanOrEqual(before + 10)
})
