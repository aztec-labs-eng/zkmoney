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

/**
 * L2→L1 the whole way: a deposited balance is burned to an L1 address over the sponsored rail, and
 * the sandbox relayer finalizes it through the portal. The L1 token balance of a recipient
 * nothing else in the suite touches is the only assertion that cannot be faked by local state.
 *
 * The sheet stays on its status step once the burn is signed; leaving it hands the burn to the
 * bell. The durable record and the L1 balance verify that it completed; its Activity row opens the
 * details.
 */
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

  // Amount step: the typed figure leaves the balance, fee included; no gas keeps the direct rail.
  await sheet.getByTestId("withdraw-amount").fill(WITHDRAW_AMOUNT)
  const confirm = await continueToReview(sheet)
  await expect(confirm).toBeEnabled({ timeout: 120_000 })
  await confirm.click()

  // The record is seeded at Confirm as `submitting` and advances once the burn mines. Both the
  // absence of a record and a record stuck pre-mine have to read as not-yet, or the poll passes on
  // a withdrawal that never happened.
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

  // Once the passkey is done the sheet leaves for the Wallet page, where the bell and the activity
  // carry the release.
  await leaveWithdrawalStatus(sheet)
  expect(new URL(page.url()).pathname).toBe("/wallet")

  // Finalization is oxide's relayer calling the portal. It needs the burn proven, which needs
  // blocks — nothing mines on its own under --no-ticker.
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

  // The burn came out of the wallet, not out of thin air.
  await navigateTo(page, "Home")
  await pollBalance(page).toBeLessThan(funded)
})

async function withdrawals(page: Page): Promise<StoredWithdrawal[]> {
  return readAccountRecords<StoredWithdrawal>(page, "withdrawals")
}
