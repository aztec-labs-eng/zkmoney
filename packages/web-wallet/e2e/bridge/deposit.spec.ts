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

const DEPOSIT_TOKENS = 25n

test("deposit: a one-time address is swept into a spendable balance", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT)
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)

  await onboard(page, suiteHandle("dp"), FLOW_TIMEOUT)
  const before = await walletBalance(page)

  const sipa = await depositIntoWallet(page, DEPOSIT_TOKENS)

  await expect
    .poll(
      async () => (await depositRecords(page)).find((r) => sameAddress(r.sipaAddress, sipa))?.phase,
      { ...CHAIN_READ_POLL, timeout: 60_000 },
    )
    .toBe("claimed")
  expect(await walletBalance(page)).toBeGreaterThanOrEqual(before + Number(DEPOSIT_TOKENS) - 1)

  await navigateTo(page, "Activity")
  await expect(
    page.getByRole("main").getByRole("button", { name: "Open deposit details" }).first(),
  ).toBeVisible({ timeout: 60_000 })

  await navigateTo(page, "Deposit")
  const address = await openDepositSheet(page, 180_000)
  expect((await address.getAttribute("title"))!.toLowerCase()).not.toBe(sipa.toLowerCase())
  await page.getByTestId("deposit-copy").click()
  await expect(page.getByText(/^Waiting for your /)).toBeVisible()
})

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
