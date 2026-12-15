import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "../support/test"
import { CHAIN_READ_POLL } from "../support/chain"
import { addVirtualAuthenticator, FLOW_TIMEOUT, forwardBrowserProblems } from "../support/browser"
import { onboard } from "../support/onboarding"
import {
  depositIntoWallet,
  depositRecords,
  navigateTo,
  openDepositSheet,
  walletBalance,
} from "../support/wallet"

/**
 * The L1→L2 deposit rail from the screen a user actually uses: the deposit page hands out a
 * one-time SIPA address for this wallet's `<tag>.<ensDomain>`, an L1 transfer to it is swept by the
 * relayer, and the credit arrives as a private note nobody had to tell the wallet about.
 *
 * The privacy claim is the point of the rail, so the walk asserts the address is one-time and the
 * warnings that say so are shown — a second visit must hand out a different address.
 */
const DEPOSIT_TOKENS = 25n

test("deposit: a one-time address is swept into a spendable balance", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT)
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)

  await onboard(page, suiteHandle("dp"), FLOW_TIMEOUT)
  const before = await walletBalance(page)

  const sipa = await depositIntoWallet(page, DEPOSIT_TOKENS)

  // `claimed` is the terminal, balance-visible phase: the sweep landed, the L1→L2 message settled
  // and `store_deposit` succeeded. The balance alone cannot distinguish that from a stale read.
  await expect
    .poll(
      async () => (await depositRecords(page)).find((r) => sameAddress(r.sipaAddress, sipa))?.phase,
      { ...CHAIN_READ_POLL, timeout: 60_000 },
    )
    .toBe("claimed")
  // The deposit fee comes off the top; nothing else may. Read once: the balance holds the deposit
  // before its record reads `claimed`.
  expect(await walletBalance(page)).toBeGreaterThanOrEqual(before + Number(DEPOSIT_TOKENS) - 1)

  // The credit is a real feed entry, not just a number on the card.
  await navigateTo(page, "Activity")
  // Scoped to the content column: a row is titled by its source, so find it by its button.
  await expect(
    page.getByRole("main").getByRole("button", { name: "Open deposit details" }).first(),
  ).toBeVisible({ timeout: 60_000 })

  // One-time means one-time: the next visit must not reissue the address just funded, and copying
  // the new one moves the sheet on to waiting for funds.
  await navigateTo(page, "Deposit")
  const address = await openDepositSheet(page, 180_000)
  expect((await address.getAttribute("title"))!.toLowerCase()).not.toBe(sipa.toLowerCase())
  await page.getByTestId("deposit-copy").click()
  await expect(page.getByText(/^Waiting for your /)).toBeVisible()
})

/** The store lowercases what the screen renders checksummed. */
const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
