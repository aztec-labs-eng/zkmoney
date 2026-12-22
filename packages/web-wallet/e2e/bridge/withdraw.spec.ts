import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { parseUnits } from "viem"
import { expect, test, type Page } from "../support/test"
import { CHAIN_READ_POLL, pacedMiner } from "../support/chain"
import {
  addVirtualAuthenticator,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  readAccountRecords,
} from "../support/browser"
import { erc20Balance, L1_RECIPIENT } from "../support/l1"
import { onboard } from "../support/onboarding"
import {
  depositIntoWallet,
  continueToAmount,
  continueToReview,
  fillWithdrawalAddress,
  leaveWithdrawalStatus,
  startExistingWithdrawal,
  navigateTo,
  pollBalance,
  walletBalance,
} from "../support/wallet"

const DEPOSIT_TOKENS = 40n
const WITHDRAW_AMOUNT = "10"
const WALLET_NAME = "E2E wallet"

interface StoredWithdrawal {
  localId: string
  phase: string
  amount: string
  recipient: string
  rawAmount?: string
  proverTip?: string
  withdrawalFee?: string
  relayerTip?: string
}

test("withdraw: a sponsored burn is finalized to the L1 recipient", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT)
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)

  await onboard(page, suiteHandle("wd"), FLOW_TIMEOUT)
  await depositIntoWallet(page, DEPOSIT_TOKENS)
  const funded = await walletBalance(page)
  const l1Before = await erc20Balance(L1_RECIPIENT)

  await navigateTo(page, "Withdraw")
  const sheet = await startExistingWithdrawal(page)
  await fillWithdrawalAddress(sheet, L1_RECIPIENT, WALLET_NAME)
  await continueToAmount(sheet)

  await sheet.getByTestId("withdraw-amount").fill(WITHDRAW_AMOUNT)
  const confirm = await continueToReview(sheet)
  await expect(confirm).toBeEnabled({ timeout: 120_000 })
  await confirm.click()

  await expect
    .poll(async () => (await withdrawals(page))[0]?.phase ?? "none", {
      timeout: 300_000,
      intervals: [5_000],
    })
    .toMatch(/l2_mined|awaiting_proven|finalizing_l1|done/)
  const burned = (await withdrawals(page))[0]!
  expect(burned.recipient.toLowerCase()).toBe(L1_RECIPIENT.toLowerCase())
  expect(BigInt(burned.rawAmount!)).toBe(parseUnits(WITHDRAW_AMOUNT, 18))
  const net =
    BigInt(burned.rawAmount!) -
    BigInt(burned.proverTip ?? 0) -
    BigInt(burned.withdrawalFee ?? 0) -
    BigInt(burned.relayerTip!)

  await leaveWithdrawalStatus(sheet)
  expect(new URL(page.url()).pathname).toBe("/wallet")

  const mine = pacedMiner()
  await expect
    .poll(
      async () => {
        await mine()
        return (await erc20Balance(L1_RECIPIENT)) - l1Before
      },
      { ...CHAIN_READ_POLL, timeout: 600_000 },
    )
    .toBe(net)
  await expect.poll(async () => (await withdrawals(page))[0]?.phase, CHAIN_READ_POLL).toBe("done")

  await navigateTo(page, "Activity")
  await page
    .getByRole("main")
    .getByRole("button", { name: "Open withdrawal details" })
    .filter({ hasText: WALLET_NAME })
    .click()
  const details = page.getByRole("dialog", { name: "Withdrawal details", exact: true })
  await expect(details.getByText("Paid", { exact: true })).toBeVisible()
  await details.getByRole("button", { name: "Close", exact: true }).click()
  await expect(details).toBeHidden()

  await navigateTo(page, "Home")
  await pollBalance(page).toBeLessThan(funded)
})

async function withdrawals(page: Page): Promise<StoredWithdrawal[]> {
  return readAccountRecords<StoredWithdrawal>(page, "withdrawals")
}
